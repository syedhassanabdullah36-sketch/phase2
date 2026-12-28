/**
 * DISTROVA — P6.08: Deterministic Pricing Engine, Immutable Price Snapshots
 * & Discount Governance.
 *
 * Module Version: `p6.08.v1`
 * Import Policy: DEEP-IMPORT ONLY — do NOT re-export from `src/shared/index.ts`.
 *
 * PURE & ISOMORPHIC GUARANTEES:
 * - Zero floating-point monetary or percentage arithmetic (strict `BigInt` only).
 * - Reuses Foundation `PaisaAmount`, `RoundingMode`, `allocatePaisaByWeights`,
 *   `multiplyPaisaByScaledQuantity`, `ScaledQuantity`, `QUANTITY_SCALE_BIGINT`,
 *   `SUPPORTED_COST_CURRENCY` ('PKR'), and `MAX_COST_PAISA`.
 * - Zero clock (`Date.now` / `new Date`), randomness, network, filesystem, or DB calls.
 * - Zero mutation of caller-owned inputs; all outputs are deep-frozen.
 *
 * GOVERNANCE & POLICY BOUNDARY:
 * - `P6-OD-01`–`P6-OD-10` remain `UNRESOLVED_POLICY_REQUIRED` in authoritative
 *   `P6_OWNER_DECISION_REGISTER`. Caller-supplied approval flags CANNOT ratify them.
 * - Default `policyMode: 'enforce_ratified_policy'` FAILS CLOSED with
 *   `BLOCKED_UNRESOLVED_POLICY`.
 * - Explicit `policyMode: 'explicit_caller_simulation'` computes deterministic
 *   pre-tax previews from fully specified caller policy inputs while marking every
 *   snapshot `isPolicyRatified: false`, `isProductionAuthorized: false`,
 *   `taxAmountPaisa: null`, and `grandTotalPaisa: null`.
 * - `ActorKind.AiAgent` is unconditionally rejected (`NO_AI`).
 * - Integrity digest uses a pure isomorphic dual-64-bit FNV-1a checksum paired with
 *   full exact BigInt recomputation verification (NOT a claim of cryptographic HMAC/signing).
 */

import type { ProductId } from './catalogue.ts';
import type { PackagingId, SerializedRational, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE_BIGINT } from './constants.ts';
import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  RoundingMode,
  addPaisa,
  allocatePaisaByWeights,
  asPaisa,
  multiplyPaisaByScaledQuantity,
  serializePaisa,
  subtractPaisa,
  sumPaisa,
  type PaisaAmount,
} from './money.ts';
import type { CommercialTermSnapshotId } from './partyCommercialProfileContracts.ts';
import type { CustomerRelationshipId } from './relationshipLifecycleArchitectureContracts.ts';
import {
  MAX_SALES_ID_LENGTH,
  MAX_SALES_ORDER_LINES,
  P6_OWNER_DECISION_REGISTER,
  type SalesOrderLineId,
  type SalesPriceSnapshotId,
} from './salesOrderContracts.ts';
import { serializeScaledQuantity, type ScaledQuantity } from './quantity.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';

export const SALES_PRICING_ENGINE_VERSION = 'p6.08.v1' as const;
export const PRICING_INTEGRITY_ALGORITHM = 'canonical-json-fnv1a64x2' as const;
export const MAX_LINE_DISCOUNTS = 10 as const;
export const MAX_RATIONAL_DIGITS = 30 as const;
const MAX_SCAN_DEPTH = 16 as const;
const MAX_SCAN_NODES = 10_000 as const;

const UNSIGNED_INT_PATTERN = /^\d+$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set<string>(Object.values(RoundingMode));

export type DiscountStackingMode = 'single_only' | 'ordered_additive' | 'ordered_compound';
const VALID_STACKING_MODES: ReadonlySet<string> = new Set<DiscountStackingMode>([
  'single_only',
  'ordered_additive',
  'ordered_compound',
]);

export type PricingPolicyMode = 'enforce_ratified_policy' | 'explicit_caller_simulation';

export type TaxCalculationMode = 'defer_null_unresolved_p6_od_04' | 'compute_tax';

export enum PricingErrorCode {
  MalformedInput = 'MALFORMED_INPUT',
  UnsafeObjectStructure = 'UNSAFE_OBJECT_STRUCTURE',
  InvalidIdentifier = 'INVALID_IDENTIFIER',
  InvalidCurrency = 'INVALID_CURRENCY',
  InvalidQuantity = 'INVALID_QUANTITY',
  InvalidPrice = 'INVALID_PRICE',
  InvalidPackagingConversion = 'INVALID_PACKAGING_CONVERSION',
  InvalidDiscountInput = 'INVALID_DISCOUNT_INPUT',
  DuplicateLineId = 'DUPLICATE_LINE_ID',
  ExceedsMaxLines = 'EXCEEDS_MAX_LINES',
  TenantMismatch = 'TENANT_MISMATCH',
  AiActorForbidden = 'AI_ACTOR_FORBIDDEN',
  PriceWindowInvalidOrExpired = 'PRICE_WINDOW_INVALID_OR_EXPIRED',
  MissingRequiredPolicyInput = 'MISSING_REQUIRED_POLICY_INPUT',
  UnresolvedPolicyBlocked = 'UNRESOLVED_POLICY_BLOCKED',
  TaxPolicyUnresolved = 'TAX_POLICY_UNRESOLVED',
  DiscountExceedsGross = 'DISCOUNT_EXCEEDS_GROSS',
  AllocationConservationFailed = 'ALLOCATION_CONSERVATION_FAILED',
  ArithmeticOverflow = 'ARITHMETIC_OVERFLOW',
  SnapshotVersionUnsupported = 'SNAPSHOT_VERSION_UNSUPPORTED',
  SnapshotIntegrityMismatch = 'SNAPSHOT_INTEGRITY_MISMATCH',
  SnapshotRecomputationMismatch = 'SNAPSHOT_RECOMPUTATION_MISMATCH',
  SnapshotNotImmutable = 'SNAPSHOT_NOT_IMMUTABLE',
}

export interface PricingDiagnostic {
  readonly code: PricingErrorCode;
  readonly path: string;
  readonly message: string;
}

export interface EffectivePriceWindow {
  readonly validFromIso: string;
  readonly validUntilIso: string | null;
}

export interface PricingActorContext {
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly tenantId: TenantId;
}

export interface CustomerPricingContext {
  readonly tenantId: TenantId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly currency: SupportedCostCurrency;
  readonly effectiveAtIso: string;
  readonly commercialTermSnapshotId: CommercialTermSnapshotId | null;
}

export interface FixedPaisaDiscountRule {
  readonly kind: 'fixed_paisa';
  readonly discountId: string;
  readonly priority: number;
  readonly amountPaisa: PaisaAmount;
  readonly schemeRefId: string | null;
}

export interface ExactRatioDiscountRule {
  readonly kind: 'exact_ratio';
  readonly discountId: string;
  readonly priority: number;
  readonly numerator: string;
  readonly denominator: string;
  readonly schemeRefId: string | null;
}

export type DiscountRuleInput = FixedPaisaDiscountRule | ExactRatioDiscountRule;

export interface PricingLineInput {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly lineNumber: number;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly packagingConversionRatio: SerializedRational | null;
  readonly orderedQty: ScaledQuantity;
  readonly unitListPricePaisa: PaisaAmount | null;
  readonly priceWindow: EffectivePriceWindow;
  readonly currency: SupportedCostCurrency;
  readonly lineDiscounts: readonly DiscountRuleInput[];
  readonly eligibleForOrderDiscount: boolean;
}

export interface ExplicitSimulationPolicyInput {
  readonly roundingMode: RoundingMode;
  readonly discountStackingMode: DiscountStackingMode;
  readonly orderDiscountBasis: 'after_line_discounts' | 'reject_if_order_discount_present';
}

export interface PricingCalculationRequest {
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly actor: PricingActorContext;
  readonly customer: CustomerPricingContext;
  readonly policyMode?: PricingPolicyMode;
  readonly simulationPolicy?: ExplicitSimulationPolicyInput | null;
  readonly taxMode?: TaxCalculationMode;
  readonly lines: readonly PricingLineInput[];
  readonly orderDiscount: DiscountRuleInput | null;
  /** Caller claims are explicitly ignored; P6-OD-01..10 cannot be ratified by callers. */
  readonly ownerRatificationClaim?: boolean;
}

export interface PricingLineCalculationResult {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly lineNumber: number;
  readonly productId: ProductId;
  readonly orderedQty: ScaledQuantity;
  readonly unitListPricePaisa: PaisaAmount;
  readonly lineGrossPaisa: PaisaAmount;
  readonly lineLevelDiscountPaisa: PaisaAmount;
  readonly allocatedOrderDiscountPaisa: PaisaAmount;
  readonly lineTotalDiscountPaisa: PaisaAmount;
  readonly lineNetBeforeTaxPaisa: PaisaAmount;
  readonly taxAmountPaisa: null;
  readonly lineTotalWithTaxPaisa: null;
}

export interface SerializedDiscountApplication {
  readonly discountId: string;
  readonly kind: 'fixed_paisa' | 'exact_ratio';
  readonly priority: number;
  readonly basePaisa: string;
  readonly appliedPaisa: string;
  readonly schemeRefId: string | null;
}

export interface SerializedLineInputRecord {
  readonly salesOrderLineId: string;
  readonly lineNumber: number;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly packagingId: string | null;
  readonly packagingConversionRatio: SerializedRational | null;
  readonly orderedQtyScaled: string;
  readonly unitListPricePaisa: string;
  readonly priceWindow: EffectivePriceWindow;
  readonly currency: SupportedCostCurrency;
  readonly lineDiscounts: readonly (
    | {
        readonly kind: 'fixed_paisa';
        readonly discountId: string;
        readonly priority: number;
        readonly amountPaisa: string;
        readonly schemeRefId: string | null;
      }
    | {
        readonly kind: 'exact_ratio';
        readonly discountId: string;
        readonly priority: number;
        readonly numerator: string;
        readonly denominator: string;
        readonly schemeRefId: string | null;
      }
  )[];
  readonly eligibleForOrderDiscount: boolean;
}

export interface SerializedLineOutputRecord {
  readonly salesOrderLineId: string;
  readonly lineNumber: number;
  readonly productId: string;
  readonly lineGrossPaisa: string;
  readonly lineLevelDiscountPaisa: string;
  readonly allocatedOrderDiscountPaisa: string;
  readonly lineTotalDiscountPaisa: string;
  readonly lineNetBeforeTaxPaisa: string;
  readonly taxAmountPaisa: null;
  readonly lineTotalWithTaxPaisa: null;
  readonly appliedLineDiscounts: readonly SerializedDiscountApplication[];
}

export interface ImmutablePricingCalculationSnapshot {
  readonly calculationVersion: typeof SALES_PRICING_ENGINE_VERSION;
  readonly integrityAlgorithm: typeof PRICING_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly isImmutable: true;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly policyReferences: {
    readonly pricingAndDiscountPolicyId: 'P6-OD-03';
    readonly pricingAndDiscountPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
    readonly taxPolicyId: 'P6-OD-04';
    readonly taxPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
    readonly roundingMode: RoundingMode;
    readonly discountStackingMode: DiscountStackingMode;
    readonly orderDiscountBasis: 'after_line_discounts' | 'reject_if_order_discount_present';
    readonly taxMode: 'defer_null_unresolved_p6_od_04';
    readonly callerRatificationClaimIgnored: boolean;
  };
  readonly inputs: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
    readonly customerRelationshipId: string;
    readonly currency: SupportedCostCurrency;
    readonly effectiveAtIso: string;
    readonly commercialTermSnapshotId: string | null;
    readonly lines: readonly SerializedLineInputRecord[];
    readonly orderDiscount:
      | null
      | {
          readonly kind: 'fixed_paisa';
          readonly discountId: string;
          readonly priority: number;
          readonly amountPaisa: string;
          readonly schemeRefId: string | null;
        }
      | {
          readonly kind: 'exact_ratio';
          readonly discountId: string;
          readonly priority: number;
          readonly numerator: string;
          readonly denominator: string;
          readonly schemeRefId: string | null;
        };
  };
  readonly outputs: {
    readonly lines: readonly SerializedLineOutputRecord[];
    readonly grossSubtotalPaisa: string;
    readonly totalLineDiscountPaisa: string;
    readonly orderDiscountComputedPaisa: string;
    readonly totalOrderDiscountAllocatedPaisa: string;
    readonly totalDiscountPaisa: string;
    readonly netBeforeTaxPaisa: string;
    readonly totalTaxPaisa: null;
    readonly grandTotalPaisa: null;
  };
}

export interface PricingSuccessResult {
  readonly status: 'CALCULATED_PREVIEW_POLICY_UNRATIFIED';
  readonly ok: true;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly snapshot: ImmutablePricingCalculationSnapshot;
  readonly lines: readonly PricingLineCalculationResult[];
  readonly grossSubtotalPaisa: PaisaAmount;
  readonly totalLineDiscountPaisa: PaisaAmount;
  readonly orderDiscountComputedPaisa: PaisaAmount;
  readonly totalOrderDiscountAllocatedPaisa: PaisaAmount;
  readonly totalDiscountPaisa: PaisaAmount;
  readonly netBeforeTaxPaisa: PaisaAmount;
  readonly totalTaxPaisa: null;
  readonly grandTotalPaisa: null;
  readonly diagnostics: readonly PricingDiagnostic[];
}

export interface PricingFailureResult {
  readonly status: 'BLOCKED_UNRESOLVED_POLICY' | 'INVALID_INPUT';
  readonly ok: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly blockedDecisionIds: readonly ('P6-OD-03' | 'P6-OD-04')[];
  readonly diagnostics: readonly PricingDiagnostic[];
}

export type PricingCalculationResult = PricingSuccessResult | PricingFailureResult;

export interface SnapshotVerificationResult {
  readonly valid: boolean;
  readonly calculationVersion: string | null;
  readonly diagnostics: readonly PricingDiagnostic[];
}

// ---------------------------------------------------------------------------
// Internal pure helpers (no mutation, no floats, no clock, no randomness)
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as unknown as object;
  if (seen.has(obj)) {
    return value;
  }
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function makeDiagnostic(code: PricingErrorCode, path: string, message: string): PricingDiagnostic {
  return Object.freeze({ code, path, message });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanHostileInput(
  value: unknown,
  path: string,
  diagnostics: PricingDiagnostic[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { count: 0 },
): void {
  if (depth > MAX_SCAN_DEPTH) {
    diagnostics.push(
      makeDiagnostic(PricingErrorCode.UnsafeObjectStructure, path, 'Input nesting exceeds safe depth.'),
    );
    return;
  }
  counter.count += 1;
  if (counter.count > MAX_SCAN_NODES) {
    diagnostics.push(
      makeDiagnostic(PricingErrorCode.UnsafeObjectStructure, path, 'Input graph exceeds safe node bound.'),
    );
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (seen.has(value)) {
    diagnostics.push(
      makeDiagnostic(PricingErrorCode.UnsafeObjectStructure, path, 'Circular object reference rejected.'),
    );
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc || desc.get || desc.set) {
        diagnostics.push(
          makeDiagnostic(
            PricingErrorCode.UnsafeObjectStructure,
            `${path}[${i}]`,
            'Sparse or accessor array element rejected.',
          ),
        );
        return;
      }
      scanHostileInput(desc.value, `${path}[${i}]`, diagnostics, seen, depth + 1, counter);
    }
    return;
  }

  if (!isPlainObject(value)) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.UnsafeObjectStructure,
        path,
        'Only plain data objects and arrays are accepted.',
      ),
    );
    return;
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.UnsafeObjectStructure,
          path,
          'Symbol keys are not permitted in pricing payloads.',
        ),
      );
      return;
    }
    if (FORBIDDEN_KEYS.has(key)) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.UnsafeObjectStructure,
          `${path}.${key}`,
          `Forbidden prototype-pollution key "${key}" rejected.`,
        ),
      );
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get || desc.set) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.UnsafeObjectStructure,
          `${path}.${key}`,
          'Accessor properties (getters/setters) are rejected.',
        ),
      );
      return;
    }
    scanHostileInput(desc.value, `${path}.${key}`, diagnostics, seen, depth + 1, counter);
  }
}

function validateId(raw: unknown, path: string, diagnostics: PricingDiagnostic[]): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    diagnostics.push(makeDiagnostic(PricingErrorCode.InvalidIdentifier, path, 'Expected non-empty string ID.'));
    return null;
  }
  if (raw !== raw.trim() || raw.length > MAX_SALES_ID_LENGTH || CONTROL_CHAR_PATTERN.test(raw)) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.InvalidIdentifier,
        path,
        `Identifier must be trimmed, <= ${MAX_SALES_ID_LENGTH} chars, and free of control characters.`,
      ),
    );
    return null;
  }
  return raw;
}

function validateIsoUtc(raw: unknown, path: string, diagnostics: PricingDiagnostic[]): string | null {
  if (typeof raw !== 'string' || !STRICT_ISO_UTC_PATTERN.test(raw)) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.PriceWindowInvalidOrExpired,
        path,
        'Timestamp must be strict ISO-8601 UTC format (YYYY-MM-DDTHH:mm:ssZ).',
      ),
    );
    return null;
  }
  return raw;
}

function parseIsoUtcEpochMicros(iso: string): bigint | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = Number.parseInt(match[6], 10);
  const fracStr = (match[7] ?? '').padEnd(9, '0');
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return null;

  // Compute days since 0000-01-01 deterministically without Date.parse/new Date
  let totalDays = 0n;
  const y = BigInt(year);
  const prevY = y - 1n;
  totalDays += prevY * 365n + prevY / 4n - prevY / 100n + prevY / 400n;
  const monthOffsets = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  totalDays += BigInt(monthOffsets[month - 1] + (month > 2 && isLeap ? 1 : 0) + (day - 1));
  const totalSeconds =
    totalDays * 86400n + BigInt(hour) * 3600n + BigInt(minute) * 60n + BigInt(second);
  return totalSeconds * 1_000_000_000n + BigInt(fracStr);
}

function divideExactRational(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n || mode === RoundingMode.Trunc) {
    return quotient;
  }
  if (mode === RoundingMode.Floor) {
    return numerator < 0n ? quotient - 1n : quotient;
  }
  // HALF_UP (ties away from zero, matching src/shared/money.ts)
  const absRem = remainder < 0n ? -remainder : remainder;
  if (absRem * 2n >= denominator) {
    return numerator < 0n ? quotient - 1n : quotient + 1n;
  }
  return quotient;
}

function parsePositiveBigIntString(
  raw: unknown,
  allowZero: boolean,
  path: string,
  code: PricingErrorCode,
  diagnostics: PricingDiagnostic[],
): bigint | null {
  if (typeof raw !== 'string' || !UNSIGNED_INT_PATTERN.test(raw) || raw.length > MAX_RATIONAL_DIGITS) {
    diagnostics.push(
      makeDiagnostic(code, path, `Expected unsigned base-10 integer string (<= ${MAX_RATIONAL_DIGITS} digits).`),
    );
    return null;
  }
  const value = BigInt(raw);
  if (!allowZero && value <= 0n) {
    diagnostics.push(makeDiagnostic(code, path, 'Value must be strictly positive.'));
    return null;
  }
  return value;
}

function validateDiscountRule(
  raw: unknown,
  path: string,
  diagnostics: PricingDiagnostic[],
):
  | {
      readonly kind: 'fixed_paisa';
      readonly discountId: string;
      readonly priority: number;
      readonly amountPaisa: bigint;
      readonly schemeRefId: string | null;
    }
  | {
      readonly kind: 'exact_ratio';
      readonly discountId: string;
      readonly priority: number;
      readonly numerator: bigint;
      readonly denominator: bigint;
      readonly schemeRefId: string | null;
    }
  | null {
  if (!isPlainObject(raw)) {
    diagnostics.push(makeDiagnostic(PricingErrorCode.InvalidDiscountInput, path, 'Discount rule must be a plain object.'));
    return null;
  }
  const discountId = validateId(raw.discountId, `${path}.discountId`, diagnostics);
  const priority = raw.priority;
  if (typeof priority !== 'number' || !Number.isSafeInteger(priority) || priority < 0) {
    diagnostics.push(
      makeDiagnostic(PricingErrorCode.InvalidDiscountInput, `${path}.priority`, 'Priority must be a non-negative safe integer.'),
    );
    return null;
  }
  let schemeRefId: string | null = null;
  if (raw.schemeRefId !== null && raw.schemeRefId !== undefined) {
    schemeRefId = validateId(raw.schemeRefId, `${path}.schemeRefId`, diagnostics);
  } else if (raw.schemeRefId === undefined) {
    diagnostics.push(
      makeDiagnostic(PricingErrorCode.InvalidDiscountInput, `${path}.schemeRefId`, 'schemeRefId must be explicitly string or null.'),
    );
    return null;
  }

  if (raw.kind === 'fixed_paisa') {
    if (typeof raw.amountPaisa !== 'bigint') {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidDiscountInput,
          `${path}.amountPaisa`,
          'Fixed discount amountPaisa must be a BigInt (no floating-point numbers).',
        ),
      );
      return null;
    }
    if (raw.amountPaisa < 0n || raw.amountPaisa > MAX_COST_PAISA) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidDiscountInput,
          `${path}.amountPaisa`,
          'Fixed discount amountPaisa must be within [0n, MAX_COST_PAISA].',
        ),
      );
      return null;
    }
    if (discountId === null) return null;
    return { kind: 'fixed_paisa', discountId, priority, amountPaisa: raw.amountPaisa, schemeRefId };
  }

  if (raw.kind === 'exact_ratio') {
    const numerator = parsePositiveBigIntString(
      raw.numerator,
      true,
      `${path}.numerator`,
      PricingErrorCode.InvalidDiscountInput,
      diagnostics,
    );
    const denominator = parsePositiveBigIntString(
      raw.denominator,
      false,
      `${path}.denominator`,
      PricingErrorCode.InvalidDiscountInput,
      diagnostics,
    );
    if (numerator === null || denominator === null || discountId === null) {
      return null;
    }
    if (numerator > denominator) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidDiscountInput,
          path,
          'Exact-ratio discount cannot exceed 100% (numerator > denominator).',
        ),
      );
      return null;
    }
    return { kind: 'exact_ratio', discountId, priority, numerator, denominator, schemeRefId };
  }

  diagnostics.push(
    makeDiagnostic(
      PricingErrorCode.InvalidDiscountInput,
      `${path}.kind`,
      'Discount rule kind must be "fixed_paisa" or "exact_ratio".',
    ),
  );
  return null;
}

function serializeDiscountRule(
  rule:
    | {
        readonly kind: 'fixed_paisa';
        readonly discountId: string;
        readonly priority: number;
        readonly amountPaisa: bigint;
        readonly schemeRefId: string | null;
      }
    | {
        readonly kind: 'exact_ratio';
        readonly discountId: string;
        readonly priority: number;
        readonly numerator: bigint;
        readonly denominator: bigint;
        readonly schemeRefId: string | null;
      },
) {
  if (rule.kind === 'fixed_paisa') {
    return Object.freeze({
      kind: 'fixed_paisa' as const,
      discountId: rule.discountId,
      priority: rule.priority,
      amountPaisa: rule.amountPaisa.toString(),
      schemeRefId: rule.schemeRefId,
    });
  }
  return Object.freeze({
    kind: 'exact_ratio' as const,
    discountId: rule.discountId,
    priority: rule.priority,
    numerator: rule.numerator.toString(),
    denominator: rule.denominator.toString(),
    schemeRefId: rule.schemeRefId,
  });
}

function applyDiscountToBase(
  rule:
    | {
        readonly kind: 'fixed_paisa';
        readonly discountId: string;
        readonly priority: number;
        readonly amountPaisa: bigint;
        readonly schemeRefId: string | null;
      }
    | {
        readonly kind: 'exact_ratio';
        readonly discountId: string;
        readonly priority: number;
        readonly numerator: bigint;
        readonly denominator: bigint;
        readonly schemeRefId: string | null;
      },
  basePaisa: bigint,
  roundingMode: RoundingMode,
): bigint {
  if (rule.kind === 'fixed_paisa') {
    return rule.amountPaisa;
  }
  return divideExactRational(basePaisa * rule.numerator, rule.denominator, roundingMode);
}

function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
}

/**
 * Pure isomorphic dual-64-bit FNV-1a integrity digest (128-bit hex string).
 * Deterministic across browser & Node runtimes with zero crypto/env dependencies.
 * Always paired with full BigInt recomputation inside `verifyPricingSnapshot`.
 */
function computeCanonicalIntegrityDigest(payload: unknown): string {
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

function buildSnapshotPayloadForDigest(snapshot: Omit<ImmutablePricingCalculationSnapshot, 'integrityDigest'>) {
  return {
    calculationVersion: snapshot.calculationVersion,
    integrityAlgorithm: snapshot.integrityAlgorithm,
    priceSnapshotId: snapshot.priceSnapshotId,
    domainId: snapshot.domainId,
    aiAuthorityLevel: snapshot.aiAuthorityLevel,
    isImmutable: snapshot.isImmutable,
    isPolicyRatified: snapshot.isPolicyRatified,
    isProductionAuthorized: snapshot.isProductionAuthorized,
    policyReferences: snapshot.policyReferences,
    inputs: snapshot.inputs,
    outputs: snapshot.outputs,
  };
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Public API — Deterministic Pricing Calculation & Snapshot Verification
// ---------------------------------------------------------------------------

/**
 * Deterministically compute BigInt line extensions, discounts, largest-remainder
 * order-discount allocation, and an immutable self-contained pricing snapshot.
 *
 * Defaults to `policyMode: 'enforce_ratified_policy'`, which ALWAYS fails closed
 * while `P6-OD-03` / `P6-OD-04` remain `UNRESOLVED_POLICY_REQUIRED`.
 */
export function calculateSalesPricing(request: PricingCalculationRequest): PricingCalculationResult {
  const diagnostics: PricingDiagnostic[] = [];

  // 1. Hostile-input scan before dereferencing nested values
  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) {
    return deepFreeze({
      status: 'INVALID_INPUT',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: [],
      diagnostics,
    });
  }

  // 2. Policy & NO_AI gates (authoritative register cannot be bypassed by caller flags)
  const policyMode: PricingPolicyMode = request.policyMode ?? 'enforce_ratified_policy';
  const taxMode: TaxCalculationMode = request.taxMode ?? 'defer_null_unresolved_p6_od_04';
  const callerRatificationClaimIgnored = request.ownerRatificationClaim === true;

  if (policyMode !== 'enforce_ratified_policy' && policyMode !== 'explicit_caller_simulation') {
    return deepFreeze({
      status: 'INVALID_INPUT',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: [],
      diagnostics: [
        makeDiagnostic(
          PricingErrorCode.MalformedInput,
          'request.policyMode',
          'policyMode must be "enforce_ratified_policy" or "explicit_caller_simulation".',
        ),
      ],
    });
  }

  if (request.actor?.actorKind === ActorKind.AiAgent) {
    return deepFreeze({
      status: 'INVALID_INPUT',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: [],
      diagnostics: [
        makeDiagnostic(
          PricingErrorCode.AiActorForbidden,
          'request.actor.actorKind',
          'AI actors cannot execute or authorize commercial pricing calculations (NO_AI).',
        ),
      ],
    });
  }

  const p6Od03Status = P6_OWNER_DECISION_REGISTER['P6-OD-03'].status;
  const p6Od04Status = P6_OWNER_DECISION_REGISTER['P6-OD-04'].status;

  if (policyMode === 'enforce_ratified_policy' && p6Od03Status === 'UNRESOLVED_POLICY_REQUIRED') {
    const blocked: ('P6-OD-03' | 'P6-OD-04')[] =
      taxMode !== 'defer_null_unresolved_p6_od_04' && p6Od04Status === 'UNRESOLVED_POLICY_REQUIRED'
        ? ['P6-OD-03', 'P6-OD-04']
        : ['P6-OD-03'];
    return deepFreeze({
      status: 'BLOCKED_UNRESOLVED_POLICY',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: blocked,
      diagnostics: [
        makeDiagnostic(
          PricingErrorCode.UnresolvedPolicyBlocked,
          'request.policyMode',
          'Pricing & discount calculation is blocked: P6-OD-03 remains UNRESOLVED_POLICY_REQUIRED (caller ratification flags are ignored).',
        ),
      ],
    });
  }

  if (taxMode !== 'defer_null_unresolved_p6_od_04') {
    if (taxMode !== 'compute_tax') {
      return deepFreeze({
        status: 'INVALID_INPUT',
        ok: false,
        isPolicyRatified: false,
        isProductionAuthorized: false,
        blockedDecisionIds: [],
        diagnostics: [
          makeDiagnostic(
            PricingErrorCode.MalformedInput,
            'request.taxMode',
            'Unsupported taxMode value.',
          ),
        ],
      });
    }
    if (p6Od04Status === 'UNRESOLVED_POLICY_REQUIRED') {
      return deepFreeze({
        status: 'BLOCKED_UNRESOLVED_POLICY',
        ok: false,
        isPolicyRatified: false,
        isProductionAuthorized: false,
        blockedDecisionIds: ['P6-OD-04'],
        diagnostics: [
          makeDiagnostic(
            PricingErrorCode.TaxPolicyUnresolved,
            'request.taxMode',
            'Tax computation is blocked: P6-OD-04 remains UNRESOLVED_POLICY_REQUIRED. No GST/FBR rates may be invented.',
          ),
        ],
      });
    }
  }

  // 3. Require explicit simulation policy (zero hidden default rounding/stacking)
  const sim = request.simulationPolicy;
  if (!sim || !isPlainObject(sim)) {
    return deepFreeze({
      status: 'INVALID_INPUT',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: ['P6-OD-03'],
      diagnostics: [
        makeDiagnostic(
          PricingErrorCode.MissingRequiredPolicyInput,
          'request.simulationPolicy',
          'Explicit roundingMode, discountStackingMode, and orderDiscountBasis are required.',
        ),
      ],
    });
  }

  if (typeof sim.roundingMode !== 'string' || !VALID_ROUNDING_MODES.has(sim.roundingMode)) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.MissingRequiredPolicyInput,
        'request.simulationPolicy.roundingMode',
        'Explicit valid RoundingMode (HALF_UP | FLOOR | TRUNC) is required.',
      ),
    );
  }
  if (
    typeof sim.discountStackingMode !== 'string' ||
    !VALID_STACKING_MODES.has(sim.discountStackingMode)
  ) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.MissingRequiredPolicyInput,
        'request.simulationPolicy.discountStackingMode',
        'Explicit valid discountStackingMode (single_only | ordered_additive | ordered_compound) is required.',
      ),
    );
  }
  if (
    sim.orderDiscountBasis !== 'after_line_discounts' &&
    sim.orderDiscountBasis !== 'reject_if_order_discount_present'
  ) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.MissingRequiredPolicyInput,
        'request.simulationPolicy.orderDiscountBasis',
        'Explicit orderDiscountBasis is required.',
      ),
    );
  }

  // 4. Validate header context & actor
  const priceSnapshotId = validateId(request.priceSnapshotId, 'request.priceSnapshotId', diagnostics);
  const actorId = validateId(request.actor?.actorId, 'request.actor.actorId', diagnostics);
  const actorTenantId = validateId(request.actor?.tenantId, 'request.actor.tenantId', diagnostics);
  const actorKind = request.actor?.actorKind;
  if (actorKind !== ActorKind.HumanUser && actorKind !== ActorKind.ServiceAccount) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.MalformedInput,
        'request.actor.actorKind',
        'ActorKind must be human_user or service_account.',
      ),
    );
  }

  const customerTenantId = validateId(request.customer?.tenantId, 'request.customer.tenantId', diagnostics);
  const customerRelationshipId = validateId(
    request.customer?.customerRelationshipId,
    'request.customer.customerRelationshipId',
    diagnostics,
  );
  if (request.customer?.currency !== SUPPORTED_COST_CURRENCY) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.InvalidCurrency,
        'request.customer.currency',
        `Only "${SUPPORTED_COST_CURRENCY}" is supported without FX conversion (non-PKR blocked behind P5-OD-13/OD-06).`,
      ),
    );
  }
  const effectiveAtIso = validateIsoUtc(request.customer?.effectiveAtIso, 'request.customer.effectiveAtIso', diagnostics);
  const effectiveAtEpoch = effectiveAtIso ? parseIsoUtcEpochMicros(effectiveAtIso) : null;
  if (effectiveAtIso && effectiveAtEpoch === null) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.PriceWindowInvalidOrExpired,
        'request.customer.effectiveAtIso',
        'Invalid calendar date/time in effectiveAtIso.',
      ),
    );
  }

  let commercialTermSnapshotId: string | null = null;
  if (request.customer?.commercialTermSnapshotId !== null && request.customer?.commercialTermSnapshotId !== undefined) {
    commercialTermSnapshotId = validateId(
      request.customer.commercialTermSnapshotId,
      'request.customer.commercialTermSnapshotId',
      diagnostics,
    );
  } else if (request.customer?.commercialTermSnapshotId === undefined) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.MalformedInput,
        'request.customer.commercialTermSnapshotId',
        'commercialTermSnapshotId must be explicitly string or null.',
      ),
    );
  }

  if (actorTenantId && customerTenantId && actorTenantId !== customerTenantId) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.TenantMismatch,
        'request.customer.tenantId',
        'Customer tenantId does not match actor tenantId.',
      ),
    );
  }

  // 5. Validate lines array
  if (!Array.isArray(request.lines) || request.lines.length === 0) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.MalformedInput,
        'request.lines',
        'At least one pricing line is required.',
      ),
    );
  } else if (request.lines.length > MAX_SALES_ORDER_LINES) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.ExceedsMaxLines,
        'request.lines',
        `Line count exceeds MAX_SALES_ORDER_LINES (${MAX_SALES_ORDER_LINES}).`,
      ),
    );
  }

  if (diagnostics.length > 0) {
    return deepFreeze({
      status: 'INVALID_INPUT',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: [],
      diagnostics,
    });
  }

  const roundingMode = sim.roundingMode;
  const discountStackingMode = sim.discountStackingMode;
  const orderDiscountBasis = sim.orderDiscountBasis;

  interface ParsedLine {
    readonly salesOrderLineId: SalesOrderLineId;
    readonly lineNumber: number;
    readonly tenantId: TenantId;
    readonly productId: ProductId;
    readonly baseUnitId: UnitId;
    readonly packagingId: PackagingId | null;
    readonly packagingConversionRatio: SerializedRational | null;
    readonly convNum: bigint | null;
    readonly convDen: bigint | null;
    readonly orderedQty: ScaledQuantity;
    readonly unitListPricePaisa: PaisaAmount;
    readonly priceWindow: EffectivePriceWindow;
    readonly currency: SupportedCostCurrency;
    readonly lineDiscounts: readonly NonNullable<ReturnType<typeof validateDiscountRule>>[];
    readonly eligibleForOrderDiscount: boolean;
  }

  const seenLineIds = new Set<string>();
  const seenLineNumbers = new Set<number>();
  const parsedLines: ParsedLine[] = [];

  for (let i = 0; i < request.lines.length; i += 1) {
    const line = request.lines[i];
    const lp = `request.lines[${i}]`;
    const lineId = validateId(line.salesOrderLineId, `${lp}.salesOrderLineId`, diagnostics);
    const lineTenantId = validateId(line.tenantId, `${lp}.tenantId`, diagnostics);
    const productId = validateId(line.productId, `${lp}.productId`, diagnostics);
    const baseUnitId = validateId(line.baseUnitId, `${lp}.baseUnitId`, diagnostics);

    if (lineId !== null) {
      if (seenLineIds.has(lineId)) {
        diagnostics.push(
          makeDiagnostic(PricingErrorCode.DuplicateLineId, `${lp}.salesOrderLineId`, `Duplicate line ID "${lineId}".`),
        );
      }
      seenLineIds.add(lineId);
    }

    if (typeof line.lineNumber !== 'number' || !Number.isSafeInteger(line.lineNumber) || line.lineNumber <= 0) {
      diagnostics.push(
        makeDiagnostic(PricingErrorCode.MalformedInput, `${lp}.lineNumber`, 'lineNumber must be a positive safe integer.'),
      );
    } else if (seenLineNumbers.has(line.lineNumber)) {
      diagnostics.push(
        makeDiagnostic(PricingErrorCode.MalformedInput, `${lp}.lineNumber`, `Duplicate lineNumber ${line.lineNumber}.`),
      );
    } else {
      seenLineNumbers.add(line.lineNumber);
    }

    if (lineTenantId && customerTenantId && lineTenantId !== customerTenantId) {
      diagnostics.push(
        makeDiagnostic(PricingErrorCode.TenantMismatch, `${lp}.tenantId`, 'Line tenantId does not match customer tenantId.'),
      );
    }

    if (line.currency !== SUPPORTED_COST_CURRENCY) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidCurrency,
          `${lp}.currency`,
          `Line currency must be "${SUPPORTED_COST_CURRENCY}".`,
        ),
      );
    }

    let packagingId: PackagingId | null = null;
    if (line.packagingId !== null && line.packagingId !== undefined) {
      packagingId = validateId(line.packagingId, `${lp}.packagingId`, diagnostics) as PackagingId | null;
    } else if (line.packagingId === undefined) {
      diagnostics.push(
        makeDiagnostic(PricingErrorCode.InvalidPackagingConversion, `${lp}.packagingId`, 'packagingId must be string or null.'),
      );
    }

    let convNum: bigint | null = null;
    let convDen: bigint | null = null;
    let packagingRatio: SerializedRational | null = null;
    if (line.packagingConversionRatio !== null && line.packagingConversionRatio !== undefined) {
      if (packagingId === null) {
        diagnostics.push(
          makeDiagnostic(
            PricingErrorCode.InvalidPackagingConversion,
            `${lp}.packagingConversionRatio`,
            'packagingConversionRatio provided without packagingId.',
          ),
        );
      } else if (!isPlainObject(line.packagingConversionRatio)) {
        diagnostics.push(
          makeDiagnostic(
            PricingErrorCode.InvalidPackagingConversion,
            `${lp}.packagingConversionRatio`,
            'packagingConversionRatio must be a SerializedRational object.',
          ),
        );
      } else {
        convNum = parsePositiveBigIntString(
          line.packagingConversionRatio.numerator,
          false,
          `${lp}.packagingConversionRatio.numerator`,
          PricingErrorCode.InvalidPackagingConversion,
          diagnostics,
        );
        convDen = parsePositiveBigIntString(
          line.packagingConversionRatio.denominator,
          false,
          `${lp}.packagingConversionRatio.denominator`,
          PricingErrorCode.InvalidPackagingConversion,
          diagnostics,
        );
        if (convNum !== null && convDen !== null) {
          packagingRatio = Object.freeze({
            numerator: convNum.toString(),
            denominator: convDen.toString(),
          });
        }
      }
    } else if (line.packagingConversionRatio === undefined) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidPackagingConversion,
          `${lp}.packagingConversionRatio`,
          'packagingConversionRatio must be SerializedRational or null.',
        ),
      );
    } else if (packagingId !== null) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidPackagingConversion,
          `${lp}.packagingConversionRatio`,
          'packagingId requires an explicit positive packagingConversionRatio.',
        ),
      );
    }

    if (typeof line.orderedQty !== 'bigint' || line.orderedQty <= 0n || line.orderedQty > MAX_COST_PAISA) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidQuantity,
          `${lp}.orderedQty`,
          'orderedQty must be a positive BigInt scaled quantity within (0n, MAX_COST_PAISA].',
        ),
      );
    }

    if (
      line.unitListPricePaisa === null ||
      line.unitListPricePaisa === undefined ||
      typeof line.unitListPricePaisa !== 'bigint'
    ) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidPrice,
          `${lp}.unitListPricePaisa`,
          'unitListPricePaisa is required as a BigInt paisa amount (no implicit zero).',
        ),
      );
    } else if (line.unitListPricePaisa < 0n || line.unitListPricePaisa > MAX_COST_PAISA) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidPrice,
          `${lp}.unitListPricePaisa`,
          'unitListPricePaisa must be within [0n, MAX_COST_PAISA].',
        ),
      );
    }

    // Effective date window check: validFrom <= effectiveAt < validUntil (exact boundary = expired)
    if (!isPlainObject(line.priceWindow)) {
      diagnostics.push(
        makeDiagnostic(PricingErrorCode.PriceWindowInvalidOrExpired, `${lp}.priceWindow`, 'priceWindow is required.'),
      );
    } else {
      const fromIso = validateIsoUtc(line.priceWindow.validFromIso, `${lp}.priceWindow.validFromIso`, diagnostics);
      const fromEpoch = fromIso ? parseIsoUtcEpochMicros(fromIso) : null;
      if (fromIso && fromEpoch === null) {
        diagnostics.push(
          makeDiagnostic(PricingErrorCode.PriceWindowInvalidOrExpired, `${lp}.priceWindow.validFromIso`, 'Invalid calendar date.'),
        );
      }
      let untilEpoch: bigint | null = null;
      if (line.priceWindow.validUntilIso !== null && line.priceWindow.validUntilIso !== undefined) {
        const untilIso = validateIsoUtc(line.priceWindow.validUntilIso, `${lp}.priceWindow.validUntilIso`, diagnostics);
        untilEpoch = untilIso ? parseIsoUtcEpochMicros(untilIso) : null;
        if (untilIso && untilEpoch === null) {
          diagnostics.push(
            makeDiagnostic(PricingErrorCode.PriceWindowInvalidOrExpired, `${lp}.priceWindow.validUntilIso`, 'Invalid calendar date.'),
          );
        }
      } else if (line.priceWindow.validUntilIso === undefined) {
        diagnostics.push(
          makeDiagnostic(PricingErrorCode.PriceWindowInvalidOrExpired, `${lp}.priceWindow.validUntilIso`, 'validUntilIso must be ISO string or null.'),
        );
      }

      if (fromEpoch !== null && untilEpoch !== null && untilEpoch <= fromEpoch) {
        diagnostics.push(
          makeDiagnostic(
            PricingErrorCode.PriceWindowInvalidOrExpired,
            `${lp}.priceWindow`,
            'validUntilIso must be strictly after validFromIso.',
          ),
        );
      } else if (fromEpoch !== null && effectiveAtEpoch !== null) {
        if (effectiveAtEpoch < fromEpoch || (untilEpoch !== null && effectiveAtEpoch >= untilEpoch)) {
          diagnostics.push(
            makeDiagnostic(
              PricingErrorCode.PriceWindowInvalidOrExpired,
              `${lp}.priceWindow`,
              'Price window is not effective or has expired at effectiveAtIso.',
            ),
          );
        }
      }
    }

    if (typeof line.eligibleForOrderDiscount !== 'boolean') {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.MalformedInput,
          `${lp}.eligibleForOrderDiscount`,
          'eligibleForOrderDiscount must be explicitly boolean.',
        ),
      );
    }

    const parsedLineDiscounts: NonNullable<ReturnType<typeof validateDiscountRule>>[] = [];
    if (!Array.isArray(line.lineDiscounts)) {
      diagnostics.push(
        makeDiagnostic(PricingErrorCode.InvalidDiscountInput, `${lp}.lineDiscounts`, 'lineDiscounts must be an array (pass [] for explicit none).'),
      );
    } else if (line.lineDiscounts.length > MAX_LINE_DISCOUNTS) {
      diagnostics.push(
        makeDiagnostic(PricingErrorCode.InvalidDiscountInput, `${lp}.lineDiscounts`, `Exceeds MAX_LINE_DISCOUNTS (${MAX_LINE_DISCOUNTS}).`),
      );
    } else {
      if (line.lineDiscounts.length > 1 && discountStackingMode === 'single_only') {
        diagnostics.push(
          makeDiagnostic(
            PricingErrorCode.InvalidDiscountInput,
            `${lp}.lineDiscounts`,
            'Multiple line discounts supplied while discountStackingMode is "single_only".',
          ),
        );
      }
      const seenDiscountIds = new Set<string>();
      const seenPriorities = new Set<number>();
      for (let d = 0; d < line.lineDiscounts.length; d += 1) {
        const parsed = validateDiscountRule(line.lineDiscounts[d], `${lp}.lineDiscounts[${d}]`, diagnostics);
        if (parsed !== null) {
          if (seenDiscountIds.has(parsed.discountId)) {
            diagnostics.push(
              makeDiagnostic(
                PricingErrorCode.InvalidDiscountInput,
                `${lp}.lineDiscounts[${d}].discountId`,
                `Duplicate discountId "${parsed.discountId}" on line.`,
              ),
            );
          }
          if (discountStackingMode !== 'single_only' && seenPriorities.has(parsed.priority)) {
            diagnostics.push(
              makeDiagnostic(
                PricingErrorCode.InvalidDiscountInput,
                `${lp}.lineDiscounts[${d}].priority`,
                `Ambiguous duplicate discount priority ${parsed.priority} on line.`,
              ),
            );
          }
          seenDiscountIds.add(parsed.discountId);
          seenPriorities.add(parsed.priority);
          parsedLineDiscounts.push(parsed);
        }
      }
    }

    if (diagnostics.length === 0 && lineId && lineTenantId && productId && baseUnitId) {
      parsedLines.push({
        salesOrderLineId: lineId as SalesOrderLineId,
        lineNumber: line.lineNumber,
        tenantId: lineTenantId,
        productId: productId as ProductId,
        baseUnitId: baseUnitId as UnitId,
        packagingId,
        packagingConversionRatio: packagingRatio,
        convNum,
        convDen,
        orderedQty: line.orderedQty,
        unitListPricePaisa: line.unitListPricePaisa as PaisaAmount,
        priceWindow: Object.freeze({
          validFromIso: line.priceWindow.validFromIso,
          validUntilIso: line.priceWindow.validUntilIso,
        }),
        currency: SUPPORTED_COST_CURRENCY,
        lineDiscounts: parsedLineDiscounts,
        eligibleForOrderDiscount: line.eligibleForOrderDiscount,
      });
    }
  }

  let parsedOrderDiscount: ReturnType<typeof validateDiscountRule> = null;
  if (request.orderDiscount === undefined) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.InvalidDiscountInput,
        'request.orderDiscount',
        'orderDiscount must be explicitly provided or null (no implicit default).',
      ),
    );
  } else if (request.orderDiscount !== null) {
    if (orderDiscountBasis === 'reject_if_order_discount_present') {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.InvalidDiscountInput,
          'request.orderDiscount',
          'Order-level discount rejected under orderDiscountBasis "reject_if_order_discount_present".',
        ),
      );
    } else {
      parsedOrderDiscount = validateDiscountRule(request.orderDiscount, 'request.orderDiscount', diagnostics);
    }
  }

  if (diagnostics.length > 0) {
    return deepFreeze({
      status: 'INVALID_INPUT',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: [],
      diagnostics,
    });
  }

  // 6. Canonical deterministic line ordering: (lineNumber ASC, salesOrderLineId ASCII ASC)
  const orderedLines = [...parsedLines].sort((a, b) =>
    a.lineNumber !== b.lineNumber
      ? a.lineNumber - b.lineNumber
      : compareAscii(a.salesOrderLineId, b.salesOrderLineId),
  );

  interface LineWork {
    readonly line: ParsedLine;
    readonly lineGrossPaisa: PaisaAmount;
    readonly lineLevelDiscountPaisa: PaisaAmount;
    readonly afterLineDiscountPaisa: PaisaAmount;
    readonly appliedLineDiscounts: readonly SerializedDiscountApplication[];
  }

  const lineWork: LineWork[] = [];
  for (const line of orderedLines) {
    const rawGross =
      line.convNum !== null && line.convDen !== null
        ? divideExactRational(
            line.unitListPricePaisa * line.orderedQty * line.convNum,
            QUANTITY_SCALE_BIGINT * line.convDen,
            roundingMode,
          )
        : multiplyPaisaByScaledQuantity(line.unitListPricePaisa, line.orderedQty, roundingMode);

    if (rawGross < 0n || rawGross > MAX_COST_PAISA) {
      return deepFreeze({
        status: 'INVALID_INPUT',
        ok: false,
        isPolicyRatified: false,
        isProductionAuthorized: false,
        blockedDecisionIds: [],
        diagnostics: [
          makeDiagnostic(
            PricingErrorCode.ArithmeticOverflow,
            `line:${line.salesOrderLineId}`,
            'Computed lineGrossPaisa exceeds safe signed BIGINT range.',
          ),
        ],
      });
    }

    const lineGrossPaisa = asPaisa(rawGross);
    const sortedDiscounts = [...line.lineDiscounts].sort((a, b) =>
      a.priority !== b.priority ? a.priority - b.priority : compareAscii(a.discountId, b.discountId),
    );

    let runningRemaining = lineGrossPaisa as bigint;
    let totalLineDisc = 0n;
    const applied: SerializedDiscountApplication[] = [];

    for (const disc of sortedDiscounts) {
      const base =
        discountStackingMode === 'ordered_compound' ? runningRemaining : (lineGrossPaisa as bigint);
      const amount = applyDiscountToBase(disc, base, roundingMode);
      if (amount < 0n || amount > MAX_COST_PAISA) {
        return deepFreeze({
          status: 'INVALID_INPUT',
          ok: false,
          isPolicyRatified: false,
          isProductionAuthorized: false,
          blockedDecisionIds: [],
          diagnostics: [
            makeDiagnostic(
              PricingErrorCode.ArithmeticOverflow,
              `line:${line.salesOrderLineId}.discount:${disc.discountId}`,
              'Computed discount exceeds safe bounds.',
            ),
          ],
        });
      }
      totalLineDisc += amount;
      if (totalLineDisc > (lineGrossPaisa as bigint)) {
        return deepFreeze({
          status: 'INVALID_INPUT',
          ok: false,
          isPolicyRatified: false,
          isProductionAuthorized: false,
          blockedDecisionIds: [],
          diagnostics: [
            makeDiagnostic(
              PricingErrorCode.DiscountExceedsGross,
              `line:${line.salesOrderLineId}.discount:${disc.discountId}`,
              'Cumulative line discount exceeds line gross amount.',
            ),
          ],
        });
      }
      runningRemaining = (lineGrossPaisa as bigint) - totalLineDisc;
      applied.push(
        Object.freeze({
          discountId: disc.discountId,
          kind: disc.kind,
          priority: disc.priority,
          basePaisa: base.toString(),
          appliedPaisa: amount.toString(),
          schemeRefId: disc.schemeRefId,
        }),
      );
    }

    lineWork.push({
      line,
      lineGrossPaisa,
      lineLevelDiscountPaisa: asPaisa(totalLineDisc),
      afterLineDiscountPaisa: subtractPaisa(lineGrossPaisa, asPaisa(totalLineDisc)),
      appliedLineDiscounts: Object.freeze(applied),
    });
  }

  // 7. Order-level discount & deterministic largest-remainder allocation
  const allocatedByLineId = new Map<string, PaisaAmount>();
  for (const w of lineWork) {
    allocatedByLineId.set(w.line.salesOrderLineId, asPaisa(0n));
  }

  let orderDiscountComputedPaisa = asPaisa(0n);
  if (parsedOrderDiscount !== null) {
    const eligible = lineWork.filter((w) => w.line.eligibleForOrderDiscount && w.afterLineDiscountPaisa > 0n);
    const eligibleSubtotal = sumPaisa(eligible.map((w) => w.afterLineDiscountPaisa));
    const computed = applyDiscountToBase(parsedOrderDiscount, eligibleSubtotal, roundingMode);

    if (computed > 0n && eligible.length === 0) {
      return deepFreeze({
        status: 'INVALID_INPUT',
        ok: false,
        isPolicyRatified: false,
        isProductionAuthorized: false,
        blockedDecisionIds: [],
        diagnostics: [
          makeDiagnostic(
            PricingErrorCode.InvalidDiscountInput,
            'request.orderDiscount',
            'Positive order discount supplied with zero eligible positive-value lines.',
          ),
        ],
      });
    }
    if (computed < 0n || computed > MAX_COST_PAISA) {
      return deepFreeze({
        status: 'INVALID_INPUT',
        ok: false,
        isPolicyRatified: false,
        isProductionAuthorized: false,
        blockedDecisionIds: [],
        diagnostics: [
          makeDiagnostic(
            PricingErrorCode.ArithmeticOverflow,
            'request.orderDiscount',
            'Computed order discount exceeds safe bounds.',
          ),
        ],
      });
    }
    if (computed > eligibleSubtotal) {
      return deepFreeze({
        status: 'INVALID_INPUT',
        ok: false,
        isPolicyRatified: false,
        isProductionAuthorized: false,
        blockedDecisionIds: [],
        diagnostics: [
          makeDiagnostic(
            PricingErrorCode.DiscountExceedsGross,
            'request.orderDiscount',
            'Order discount exceeds eligible net subtotal.',
          ),
        ],
      });
    }

    orderDiscountComputedPaisa = asPaisa(computed);
    if (computed > 0n) {
      const weights = eligible.map((w) => w.afterLineDiscountPaisa as bigint);
      const shares = allocatePaisaByWeights(orderDiscountComputedPaisa, weights);
      const shareSum = sumPaisa(shares);
      if (shareSum !== orderDiscountComputedPaisa) {
        return deepFreeze({
          status: 'INVALID_INPUT',
          ok: false,
          isPolicyRatified: false,
          isProductionAuthorized: false,
          blockedDecisionIds: [],
          diagnostics: [
            makeDiagnostic(
              PricingErrorCode.AllocationConservationFailed,
              'request.orderDiscount',
              'Largest-remainder allocation failed conservation invariant.',
            ),
          ],
        });
      }
      for (let i = 0; i < eligible.length; i += 1) {
        if (shares[i] > eligible[i].afterLineDiscountPaisa) {
          return deepFreeze({
            status: 'INVALID_INPUT',
            ok: false,
            isPolicyRatified: false,
            isProductionAuthorized: false,
            blockedDecisionIds: [],
            diagnostics: [
              makeDiagnostic(
                PricingErrorCode.DiscountExceedsGross,
                `line:${eligible[i].line.salesOrderLineId}`,
                'Allocated order discount exceeded line remaining balance.',
              ),
            ],
          });
        }
        allocatedByLineId.set(eligible[i].line.salesOrderLineId, shares[i]);
      }
    }
  }

  // 8. Final line results & header conservation checks
  const lineResults: PricingLineCalculationResult[] = [];
  const lineSnapshots: SerializedLineOutputRecord[] = [];
  const lineInputRecords: SerializedLineInputRecord[] = [];

  for (const w of lineWork) {
    const allocatedOrder = allocatedByLineId.get(w.line.salesOrderLineId) ?? asPaisa(0n);
    const totalDisc = addPaisa(w.lineLevelDiscountPaisa, allocatedOrder);
    if (totalDisc > w.lineGrossPaisa) {
      return deepFreeze({
        status: 'INVALID_INPUT',
        ok: false,
        isPolicyRatified: false,
        isProductionAuthorized: false,
        blockedDecisionIds: [],
        diagnostics: [
          makeDiagnostic(
            PricingErrorCode.DiscountExceedsGross,
            `line:${w.line.salesOrderLineId}`,
            'Combined line and allocated order discount exceeds line gross.',
          ),
        ],
      });
    }
    const lineNet = subtractPaisa(w.lineGrossPaisa, totalDisc);

    lineResults.push(
      Object.freeze({
        salesOrderLineId: w.line.salesOrderLineId,
        lineNumber: w.line.lineNumber,
        productId: w.line.productId,
        orderedQty: w.line.orderedQty,
        unitListPricePaisa: w.line.unitListPricePaisa,
        lineGrossPaisa: w.lineGrossPaisa,
        lineLevelDiscountPaisa: w.lineLevelDiscountPaisa,
        allocatedOrderDiscountPaisa: allocatedOrder,
        lineTotalDiscountPaisa: totalDisc,
        lineNetBeforeTaxPaisa: lineNet,
        taxAmountPaisa: null,
        lineTotalWithTaxPaisa: null,
      }),
    );

    lineSnapshots.push(
      Object.freeze({
        salesOrderLineId: w.line.salesOrderLineId,
        lineNumber: w.line.lineNumber,
        productId: w.line.productId,
        lineGrossPaisa: serializePaisa(w.lineGrossPaisa),
        lineLevelDiscountPaisa: serializePaisa(w.lineLevelDiscountPaisa),
        allocatedOrderDiscountPaisa: serializePaisa(allocatedOrder),
        lineTotalDiscountPaisa: serializePaisa(totalDisc),
        lineNetBeforeTaxPaisa: serializePaisa(lineNet),
        taxAmountPaisa: null,
        lineTotalWithTaxPaisa: null,
        appliedLineDiscounts: w.appliedLineDiscounts,
      }),
    );

    lineInputRecords.push(
      Object.freeze({
        salesOrderLineId: w.line.salesOrderLineId,
        lineNumber: w.line.lineNumber,
        tenantId: w.line.tenantId,
        productId: w.line.productId,
        baseUnitId: w.line.baseUnitId,
        packagingId: w.line.packagingId,
        packagingConversionRatio: w.line.packagingConversionRatio,
        orderedQtyScaled: serializeScaledQuantity(w.line.orderedQty),
        unitListPricePaisa: serializePaisa(w.line.unitListPricePaisa),
        priceWindow: w.line.priceWindow,
        currency: w.line.currency,
        lineDiscounts: Object.freeze(w.line.lineDiscounts.map(serializeDiscountRule)),
        eligibleForOrderDiscount: w.line.eligibleForOrderDiscount,
      }),
    );
  }

  const grossSubtotalPaisa = sumPaisa(lineResults.map((l) => l.lineGrossPaisa));
  const totalLineDiscountPaisa = sumPaisa(lineResults.map((l) => l.lineLevelDiscountPaisa));
  const totalOrderDiscountAllocatedPaisa = sumPaisa(lineResults.map((l) => l.allocatedOrderDiscountPaisa));
  const totalDiscountPaisa = addPaisa(totalLineDiscountPaisa, totalOrderDiscountAllocatedPaisa);
  const netBeforeTaxPaisa = sumPaisa(lineResults.map((l) => l.lineNetBeforeTaxPaisa));

  if (
    grossSubtotalPaisa > MAX_COST_PAISA ||
    totalDiscountPaisa > MAX_COST_PAISA ||
    netBeforeTaxPaisa > MAX_COST_PAISA
  ) {
    return deepFreeze({
      status: 'INVALID_INPUT',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: [],
      diagnostics: [
        makeDiagnostic(
          PricingErrorCode.ArithmeticOverflow,
          'request.lines',
          'Header totals exceed safe signed BIGINT range.',
        ),
      ],
    });
  }

  if (
    totalOrderDiscountAllocatedPaisa !== orderDiscountComputedPaisa ||
    netBeforeTaxPaisa !== subtractPaisa(grossSubtotalPaisa, totalDiscountPaisa)
  ) {
    return deepFreeze({
      status: 'INVALID_INPUT',
      ok: false,
      isPolicyRatified: false,
      isProductionAuthorized: false,
      blockedDecisionIds: [],
      diagnostics: [
        makeDiagnostic(
          PricingErrorCode.AllocationConservationFailed,
          'outputs',
          'Header conservation invariant failed.',
        ),
      ],
    });
  }

  // 9. Build self-contained immutable snapshot + integrity digest
  const unsignedSnapshot: Omit<ImmutablePricingCalculationSnapshot, 'integrityDigest'> = {
    calculationVersion: SALES_PRICING_ENGINE_VERSION,
    integrityAlgorithm: PRICING_INTEGRITY_ALGORITHM,
    priceSnapshotId: priceSnapshotId as SalesPriceSnapshotId,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    isImmutable: true,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    policyReferences: {
      pricingAndDiscountPolicyId: 'P6-OD-03',
      pricingAndDiscountPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      taxPolicyId: 'P6-OD-04',
      taxPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      roundingMode,
      discountStackingMode,
      orderDiscountBasis,
      taxMode: 'defer_null_unresolved_p6_od_04',
      callerRatificationClaimIgnored,
    },
    inputs: {
      tenantId: customerTenantId as string,
      actorId: actorId as string,
      actorKind: actorKind as Exclude<ActorKind, ActorKind.AiAgent>,
      customerRelationshipId: customerRelationshipId as string,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: effectiveAtIso as string,
      commercialTermSnapshotId,
      lines: lineInputRecords,
      orderDiscount: parsedOrderDiscount ? serializeDiscountRule(parsedOrderDiscount) : null,
    },
    outputs: {
      lines: lineSnapshots,
      grossSubtotalPaisa: serializePaisa(grossSubtotalPaisa),
      totalLineDiscountPaisa: serializePaisa(totalLineDiscountPaisa),
      orderDiscountComputedPaisa: serializePaisa(orderDiscountComputedPaisa),
      totalOrderDiscountAllocatedPaisa: serializePaisa(totalOrderDiscountAllocatedPaisa),
      totalDiscountPaisa: serializePaisa(totalDiscountPaisa),
      netBeforeTaxPaisa: serializePaisa(netBeforeTaxPaisa),
      totalTaxPaisa: null,
      grandTotalPaisa: null,
    },
  };

  const integrityDigest = computeCanonicalIntegrityDigest(buildSnapshotPayloadForDigest(unsignedSnapshot));
  const snapshot: ImmutablePricingCalculationSnapshot = deepFreeze({
    ...unsignedSnapshot,
    integrityDigest,
  });

  return deepFreeze({
    status: 'CALCULATED_PREVIEW_POLICY_UNRATIFIED',
    ok: true,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    snapshot,
    lines: lineResults,
    grossSubtotalPaisa,
    totalLineDiscountPaisa,
    orderDiscountComputedPaisa,
    totalOrderDiscountAllocatedPaisa,
    totalDiscountPaisa,
    netBeforeTaxPaisa,
    totalTaxPaisa: null,
    grandTotalPaisa: null,
    diagnostics: callerRatificationClaimIgnored
      ? [
          makeDiagnostic(
            PricingErrorCode.UnresolvedPolicyBlocked,
            'request.ownerRatificationClaim',
            'Caller ownerRatificationClaim was ignored; P6-OD-03 and P6-OD-04 remain UNRESOLVED_POLICY_REQUIRED.',
          ),
        ]
      : [],
  });
}

/**
 * Validate snapshot structural integrity, immutability flags, canonical digest,
 * AND perform a full exact BigInt recomputation from embedded snapshot inputs.
 */
export function verifyPricingSnapshot(snapshot: unknown): SnapshotVerificationResult {
  const diagnostics: PricingDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({
      valid: false,
      calculationVersion: null,
      diagnostics:
        diagnostics.length > 0
          ? diagnostics
          : [makeDiagnostic(PricingErrorCode.MalformedInput, 'snapshot', 'Snapshot must be a plain object.')],
    });
  }

  const version = typeof snapshot.calculationVersion === 'string' ? snapshot.calculationVersion : null;
  if (version !== SALES_PRICING_ENGINE_VERSION) {
    return deepFreeze({
      valid: false,
      calculationVersion: version,
      diagnostics: [
        makeDiagnostic(
          PricingErrorCode.SnapshotVersionUnsupported,
          'snapshot.calculationVersion',
          `Unsupported calculationVersion "${String(version)}" (expected "${SALES_PRICING_ENGINE_VERSION}").`,
        ),
      ],
    });
  }

  if (snapshot.integrityAlgorithm !== PRICING_INTEGRITY_ALGORITHM) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.SnapshotIntegrityMismatch,
        'snapshot.integrityAlgorithm',
        `Unsupported integrityAlgorithm "${String(snapshot.integrityAlgorithm)}".`,
      ),
    );
  }
  if (snapshot.isImmutable !== true) {
    diagnostics.push(
      makeDiagnostic(PricingErrorCode.SnapshotNotImmutable, 'snapshot.isImmutable', 'Snapshot must declare isImmutable: true.'),
    );
  }
  if (snapshot.isPolicyRatified !== false || snapshot.isProductionAuthorized !== false) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.UnresolvedPolicyBlocked,
        'snapshot',
        'Snapshot cannot claim ratified policy or production authorization while P6-OD-03/04 are unresolved.',
      ),
    );
  }
  if (snapshot.domainId !== DomainId.CoreDistribution || snapshot.aiAuthorityLevel !== AiAuthorityLevel.None) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.AiActorForbidden,
        'snapshot.aiAuthorityLevel',
        'Snapshot must preserve DomainId.CoreDistribution and AiAuthorityLevel.None (NO_AI).',
      ),
    );
  }

  const policyRefs = snapshot.policyReferences;
  const inputs = snapshot.inputs;
  const outputs = snapshot.outputs;
  if (!isPlainObject(policyRefs) || !isPlainObject(inputs) || !isPlainObject(outputs)) {
    diagnostics.push(
      makeDiagnostic(PricingErrorCode.MalformedInput, 'snapshot', 'Snapshot missing policyReferences, inputs, or outputs.'),
    );
    return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
  }

  if (
    policyRefs.pricingAndDiscountPolicyId !== 'P6-OD-03' ||
    policyRefs.pricingAndDiscountPolicyStatus !== 'UNRESOLVED_POLICY_REQUIRED' ||
    policyRefs.taxPolicyId !== 'P6-OD-04' ||
    policyRefs.taxPolicyStatus !== 'UNRESOLVED_POLICY_REQUIRED' ||
    policyRefs.taxMode !== 'defer_null_unresolved_p6_od_04'
  ) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.UnresolvedPolicyBlocked,
        'snapshot.policyReferences',
        'Snapshot policy references must preserve unresolved P6-OD-03 and P6-OD-04 status.',
      ),
    );
  }

  if (outputs.totalTaxPaisa !== null || outputs.grandTotalPaisa !== null) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.TaxPolicyUnresolved,
        'snapshot.outputs',
        'totalTaxPaisa and grandTotalPaisa must remain null while P6-OD-04 is unresolved.',
      ),
    );
  }

  const claimedDigest = snapshot.integrityDigest;
  if (typeof claimedDigest !== 'string' || claimedDigest.length !== 32) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.SnapshotIntegrityMismatch,
        'snapshot.integrityDigest',
        'integrityDigest must be a 32-character hex string.',
      ),
    );
  } else {
    const unsigned = {
      calculationVersion: snapshot.calculationVersion,
      integrityAlgorithm: snapshot.integrityAlgorithm,
      priceSnapshotId: snapshot.priceSnapshotId,
      domainId: snapshot.domainId,
      aiAuthorityLevel: snapshot.aiAuthorityLevel,
      isImmutable: snapshot.isImmutable,
      isPolicyRatified: snapshot.isPolicyRatified,
      isProductionAuthorized: snapshot.isProductionAuthorized,
      policyReferences: policyRefs,
      inputs,
      outputs,
    };
    const expectedDigest = computeCanonicalIntegrityDigest(unsigned);
    if (claimedDigest !== expectedDigest) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.SnapshotIntegrityMismatch,
          'snapshot.integrityDigest',
          'Snapshot integrityDigest does not match canonical snapshot contents.',
        ),
      );
    }
  }

  // Rehydrate & recompute from embedded snapshot inputs (defends against forged digest + tampered output!)
  const rehydrateDiscount = (raw: unknown): DiscountRuleInput | null => {
    if (raw === null) return null;
    if (!isPlainObject(raw)) return null;
    if (raw.kind === 'fixed_paisa' && typeof raw.amountPaisa === 'string' && UNSIGNED_INT_PATTERN.test(raw.amountPaisa)) {
      return {
        kind: 'fixed_paisa',
        discountId: raw.discountId as string,
        priority: raw.priority as number,
        amountPaisa: asPaisa(BigInt(raw.amountPaisa)),
        schemeRefId: raw.schemeRefId as string | null,
      };
    }
    if (raw.kind === 'exact_ratio') {
      return {
        kind: 'exact_ratio',
        discountId: raw.discountId as string,
        priority: raw.priority as number,
        numerator: raw.numerator as string,
        denominator: raw.denominator as string,
        schemeRefId: raw.schemeRefId as string | null,
      };
    }
    return null;
  };

  if (!Array.isArray(inputs.lines)) {
    diagnostics.push(makeDiagnostic(PricingErrorCode.MalformedInput, 'snapshot.inputs.lines', 'inputs.lines must be an array.'));
    return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
  }

  const rehydratedLines: PricingLineInput[] = [];
  for (let i = 0; i < inputs.lines.length; i += 1) {
    const line = inputs.lines[i];
    if (
      !isPlainObject(line) ||
      typeof line.orderedQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(line.orderedQtyScaled) ||
      typeof line.unitListPricePaisa !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(line.unitListPricePaisa) ||
      !Array.isArray(line.lineDiscounts)
    ) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.SnapshotRecomputationMismatch,
          `snapshot.inputs.lines[${i}]`,
          'Malformed serialized line input prevents recomputation.',
        ),
      );
      return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
    }
    const lineDiscounts: DiscountRuleInput[] = [];
    for (let d = 0; d < line.lineDiscounts.length; d += 1) {
      const rehydrated = rehydrateDiscount(line.lineDiscounts[d]);
      if (rehydrated === null) {
        diagnostics.push(
          makeDiagnostic(
            PricingErrorCode.SnapshotRecomputationMismatch,
            `snapshot.inputs.lines[${i}].lineDiscounts[${d}]`,
            'Malformed serialized line discount prevents recomputation.',
          ),
        );
        return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
      }
      lineDiscounts.push(rehydrated);
    }
    rehydratedLines.push({
      salesOrderLineId: line.salesOrderLineId as SalesOrderLineId,
      lineNumber: line.lineNumber as number,
      tenantId: line.tenantId as TenantId,
      productId: line.productId as ProductId,
      baseUnitId: line.baseUnitId as UnitId,
      packagingId: line.packagingId as PackagingId | null,
      packagingConversionRatio: line.packagingConversionRatio as SerializedRational | null,
      orderedQty: BigInt(line.orderedQtyScaled) as ScaledQuantity,
      unitListPricePaisa: asPaisa(BigInt(line.unitListPricePaisa)),
      priceWindow: line.priceWindow as EffectivePriceWindow,
      currency: line.currency as SupportedCostCurrency,
      lineDiscounts,
      eligibleForOrderDiscount: line.eligibleForOrderDiscount as boolean,
    });
  }

  let rehydratedOrderDiscount: DiscountRuleInput | null = null;
  if (inputs.orderDiscount !== null) {
    rehydratedOrderDiscount = rehydrateDiscount(inputs.orderDiscount);
    if (rehydratedOrderDiscount === null) {
      diagnostics.push(
        makeDiagnostic(
          PricingErrorCode.SnapshotRecomputationMismatch,
          'snapshot.inputs.orderDiscount',
          'Malformed serialized order discount prevents recomputation.',
        ),
      );
      return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
    }
  }

  const recomputed = calculateSalesPricing({
    priceSnapshotId: snapshot.priceSnapshotId as SalesPriceSnapshotId,
    actor: {
      actorId: inputs.actorId as ActorId,
      actorKind: inputs.actorKind as ActorKind,
      tenantId: inputs.tenantId as TenantId,
    },
    customer: {
      tenantId: inputs.tenantId as TenantId,
      customerRelationshipId: inputs.customerRelationshipId as CustomerRelationshipId,
      currency: inputs.currency as SupportedCostCurrency,
      effectiveAtIso: inputs.effectiveAtIso as string,
      commercialTermSnapshotId: inputs.commercialTermSnapshotId as CommercialTermSnapshotId | null,
    },
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      roundingMode: policyRefs.roundingMode as RoundingMode,
      discountStackingMode: policyRefs.discountStackingMode as DiscountStackingMode,
      orderDiscountBasis: policyRefs.orderDiscountBasis as
        | 'after_line_discounts'
        | 'reject_if_order_discount_present',
    },
    taxMode: 'defer_null_unresolved_p6_od_04',
    lines: rehydratedLines,
    orderDiscount: rehydratedOrderDiscount,
  });

  if (!recomputed.ok) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.SnapshotRecomputationMismatch,
        'snapshot.inputs',
        'Snapshot inputs failed recomputation validation.',
      ),
    );
    return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
  }

  if (canonicalJsonStringify(outputs) !== canonicalJsonStringify(recomputed.snapshot.outputs)) {
    diagnostics.push(
      makeDiagnostic(
        PricingErrorCode.SnapshotRecomputationMismatch,
        'snapshot.outputs',
        'Snapshot outputs do not match exact BigInt recomputation from snapshot inputs.',
      ),
    );
  }

  return deepFreeze({
    valid: diagnostics.length === 0,
    calculationVersion: version,
    diagnostics,
  });
}
