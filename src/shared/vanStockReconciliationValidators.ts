/**
 * P9.16 — Pure, Fail-Closed Van Stock Reconciliation Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators and exact
 * integer (`BigInt` `ScaledQuantity`, `QUANTITY_SCALE = 1000`) calculators over
 * `src/shared/vanStockReconciliationContracts.ts`:
 * - Exact arithmetic with overflow guards; zero floating-point math.
 * - Strictly separates declared, acknowledged, verified_ref, and
 *   authoritative_confirmed quantities.
 * - Never subtracts unverified driver declarations from expected stock.
 * - Never treats failed delivery outcomes as physical stock returns.
 * - Enforces product, batch, expiry, unit, unit-dimension, condition-bucket,
 *   and tenant isolation across all lines and source entries.
 * - Hostile-input scanner blocking prototype pollution, getter traps, symbols,
 *   circular references, and stock-posting / adjustment bypass keys.
 * - Zero `Date.now`, `new Date`, `Math.random`, DOM, or Node I/O.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { UnitDimension } from './catalogueTaxonomy.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import { ActorKind } from './security.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  AUTHORITATIVE_EXPECTED_STOCK_SOURCE_KINDS,
  MAX_RECON_EVIDENCE_PER_SOURCE,
  MAX_RECON_LINES,
  MAX_RECON_SCALED_QUANTITY,
  MAX_RECON_SOURCE_ENTRIES_PER_LINE,
  MAX_RECON_TEXT_LENGTH,
  VAN_STOCK_DISCREPANCY_KINDS,
  VAN_STOCK_RECON_CONTRACT_VERSION,
  VAN_STOCK_RECON_LIFECYCLE_STATUSES,
  VAN_STOCK_RECON_NON_CLAIMS,
  VAN_STOCK_RECON_TERMINAL_STATUSES,
  VAN_STOCK_RECON_TRANSITION_ROLES,
  VAN_STOCK_RECON_TRANSITION_RULES,
  VAN_STOCK_SOURCE_KINDS,
  VAN_STOCK_VERIFICATION_TIERS,
  VanStockReconErrorCode,
  type TransitionVanStockReconRequest,
  type VanStockDiscrepancyKind,
  type VanStockReconAuthorityAvailability,
  type VanStockReconGroupTotal,
  type VanStockReconLifecycleStatus,
  type VanStockReconLineInput,
  type VanStockReconLineResult,
  type VanStockReconSessionRecord,
  type VanStockReconSourceEntry,
  type VanStockReconSummary,
} from './vanStockReconciliationContracts.ts';

// ---------------------------------------------------------------------------
// Public Result & Context Types
// ---------------------------------------------------------------------------

export interface VanStockReconFinding {
  readonly code: VanStockReconErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanStockReconResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanStockReconFinding[] };

export interface VanStockReconValidationContext {
  readonly expectedTenantId: string;
  readonly expectedVehicleRefId: string;
  readonly currentAsOfUtc: string;
  readonly requireOpeningSnapshot?: boolean;
  readonly requirePhysicalCount?: boolean;
  readonly requireEvidenceOnAuthoritative?: boolean;
}

export interface VanStockReconTransitionOutcome {
  readonly sessionId: TransitionVanStockReconRequest['sessionId'];
  readonly fromStatus: VanStockReconLifecycleStatus;
  readonly toStatus: VanStockReconLifecycleStatus;
  readonly nextVersion: number;
  readonly isTerminalTarget: boolean;
}

export interface VanStockReconSessionEvaluation {
  readonly session: VanStockReconSessionRecord;
  readonly lineResults: readonly VanStockReconLineResult[];
  readonly summary: VanStockReconSummary;
}

// ---------------------------------------------------------------------------
// Internal Constants & Pure Helpers
// ---------------------------------------------------------------------------

const SAFE_ID_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const VALID_DIMENSIONS = new Set<string>(Object.values(UnitDimension));

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 3_000;

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'poststockmovement',
  'poststockmovements',
  'adjustinventory',
  'adjustinventorybalance',
  'createstockreceipt',
  'reversewarehouseposting',
  'autoapproveshortage',
  'autoapprovesurplus',
  'autoresolvediscrepancy',
  'convertdeclarationtomovement',
  'createfinancialcharge',
  'deductfromsettlement',
  'bypassbatchgovernance',
  'bypassexpirygovernance',
  'bypassquarantine',
  'treatdeliveryfailureasreturn',
  'enablewarehouseposting',
  'bypassauth',
  'bypasssod',
  'markauthoritative',
]);

const REQUIRED_NON_CLAIM_FALSE_KEYS: readonly (keyof typeof VAN_STOCK_RECON_NON_CLAIMS)[] = [
  'isAuthoritativeStockLedger',
  'postsStockMovements',
  'adjustsInventoryBalances',
  'createsStockReceipts',
  'reversesWarehousePostings',
  'autoApprovesShortagesOrSurpluses',
  'convertsDriverDeclarationsToMovements',
  'convertsReconciliationToFinancialCharges',
  'authorizesEmployeeSettlementDeductions',
  'bypassesBatchExpiryOrQuarantineGovernance',
  'treatsDeliveryFailureAsPhysicalReturn',
  'isLiveReconciliation',
  'isPersisted',
  'enablesWarehousePosting',
];

function addFinding(
  findings: VanStockReconFinding[],
  code: VanStockReconErrorCode,
  path: string,
  message: string,
  severity: 'blocking' | 'warning' = 'blocking',
): void {
  findings.push({ code, severity, path, message });
}

function finalize<T>(value: T, findings: VanStockReconFinding[]): VanStockReconResult<T> {
  if (findings.some((f) => f.severity === 'blocking')) {
    return Object.freeze({ ok: false as const, findings: Object.freeze([...findings]) });
  }
  const emptyFindings: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, findings: emptyFindings });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeIdentifier(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_REGEX.test(value);
}

function isNonEmptySafeString(value: unknown, maxLen: number = MAX_RECON_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_REGEX.test(value);
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafePositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function parseIsoUtcEpochMs(iso: string): number | null {
  if (!isValidIsoUtcTimestamp(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = Number((match[7] ?? '0').padEnd(3, '0'));

  const yAdj = month <= 2 ? year - 1 : year;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const mAdj = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mAdj + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const daysSinceEpoch = era * 146097 + doe - 719468;

  return (daysSinceEpoch * 86_400 + hour * 3_600 + minute * 60 + second) * 1_000 + ms;
}

function safeAddBigInt(
  a: bigint,
  b: bigint,
  path: string,
  findings: VanStockReconFinding[],
): bigint {
  const sum = a + b;
  if (sum > MAX_RECON_SCALED_QUANTITY || sum < -MAX_RECON_SCALED_QUANTITY) {
    addFinding(
      findings,
      VanStockReconErrorCode.QuantityOverflow,
      path,
      'Scaled quantity arithmetic overflowed safe inventory bounds.',
    );
    return a;
  }
  return sum;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VanStockReconFinding[],
): boolean {
  let nodeCount = 0;
  const seen = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(
        findings,
        VanStockReconErrorCode.HostileInput,
        path,
        `Input exceeds maximum nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      addFinding(
        findings,
        VanStockReconErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (seen.has(node)) {
      addFinding(
        findings,
        VanStockReconErrorCode.HostileInput,
        path,
        'Circular reference detected in input.',
      );
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      addFinding(
        findings,
        VanStockReconErrorCode.HostileInput,
        path,
        `Input exceeds maximum node count (${MAX_SCAN_NODES}).`,
      );
      ok = false;
      return;
    }
    seen.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      addFinding(
        findings,
        VanStockReconErrorCode.HostileInput,
        path,
        'Symbol keys are forbidden in reconciliation inputs.',
      );
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(
          findings,
          VanStockReconErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype key '${key}'.`,
        );
        ok = false;
        return;
      }
      const normKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (CLIENT_BYPASS_KEYS.has(normKey)) {
        addFinding(
          findings,
          VanStockReconErrorCode.PostingBypassForbidden,
          `${path}.${key}`,
          `Forbidden posting/authority bypass key '${key}'.`,
        );
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        addFinding(
          findings,
          VanStockReconErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property '${key}' is forbidden (getter/setter trap guard).`,
        );
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
  }

  visit(root, rootPath, 0);
  return ok;
}

function validateNonClaims(
  nonClaims: unknown,
  path: string,
  findings: VanStockReconFinding[],
): void {
  if (!isRecord(nonClaims)) {
    addFinding(
      findings,
      VanStockReconErrorCode.NonClaimBoundaryBreach,
      path,
      'authorityNonClaims object is required.',
    );
    return;
  }
  for (const key of REQUIRED_NON_CLAIM_FALSE_KEYS) {
    if (nonClaims[key] !== false) {
      addFinding(
        findings,
        VanStockReconErrorCode.NonClaimBoundaryBreach,
        `${path}.${key}`,
        `Non-claim invariant '${key}' must strictly be false.`,
      );
    }
  }
  if (nonClaims.warehousePostingFlag !== 'WAREHOUSE_POSTING_DISABLED') {
    addFinding(
      findings,
      VanStockReconErrorCode.NonClaimBoundaryBreach,
      `${path}.warehousePostingFlag`,
      "warehousePostingFlag must remain 'WAREHOUSE_POSTING_DISABLED'.",
    );
  }
  if (nonClaims.aiAuthorityLevel !== VAN_STOCK_RECON_NON_CLAIMS.aiAuthorityLevel) {
    addFinding(
      findings,
      VanStockReconErrorCode.AiActorForbidden,
      `${path}.aiAuthorityLevel`,
      'aiAuthorityLevel must remain AiAuthorityLevel.None.',
    );
  }
}

function pushUniqueDiscrepancy(
  list: VanStockDiscrepancyKind[],
  kind: VanStockDiscrepancyKind,
): void {
  if (!list.includes(kind)) {
    list.push(kind);
  }
}

function compareStringsLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// 1. Authority Availability Gate (Fail-Closed)
// ---------------------------------------------------------------------------

export function assertVanStockReconAuthorityAvailable(
  availability: unknown,
): VanStockReconResult<VanStockReconAuthorityAvailability> {
  const findings: VanStockReconFinding[] = [];
  if (!scanHostileInput(availability, 'availability', findings)) {
    return finalize(null as unknown as VanStockReconAuthorityAvailability, findings);
  }
  if (!isRecord(availability)) {
    addFinding(
      findings,
      VanStockReconErrorCode.AuthorityUnavailable,
      'availability',
      'Authority availability descriptor must be an object.',
    );
    return finalize(null as unknown as VanStockReconAuthorityAvailability, findings);
  }

  const keys = [
    'stockLedgerAdapter',
    'reservationAdapter',
    'warehouseExecutionAdapter',
    'deliveryAdapter',
    'salesOrderAdapter',
    'offlineSyncAdapter',
    'auditSinkAdapter',
  ] as const;

  for (const key of keys) {
    if (availability[key] !== 'available') {
      addFinding(
        findings,
        VanStockReconErrorCode.AuthorityUnavailable,
        `availability.${key}`,
        `Required upstream authority adapter '${key}' is '${String(availability[key])}'.`,
      );
    }
  }

  if (availability.isReconciliationPostingEnabled !== false) {
    addFinding(
      findings,
      VanStockReconErrorCode.PostingBypassForbidden,
      'availability.isReconciliationPostingEnabled',
      'P9.16 reconciliation must never enable inventory posting.',
    );
  }

  return finalize(availability as unknown as VanStockReconAuthorityAvailability, findings);
}

// ---------------------------------------------------------------------------
// 2. Single Line Exact Reconciliation & Discrepancy Classifier
// ---------------------------------------------------------------------------

export function computeVanStockReconLine(
  line: VanStockReconLineInput,
  context: VanStockReconValidationContext,
  seenGlobalSourceRefIds?: Set<string>,
  linePath: string = 'line',
): VanStockReconResult<VanStockReconLineResult> {
  const findings: VanStockReconFinding[] = [];
  if (!scanHostileInput(line, linePath, findings)) {
    return finalize(null as unknown as VanStockReconLineResult, findings);
  }
  if (!isRecord(line)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, linePath, 'Line must be an object.');
    return finalize(null as unknown as VanStockReconLineResult, findings);
  }

  if (!isSafeIdentifier(line.lineId)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, `${linePath}.lineId`, 'Invalid lineId.');
  }
  if (line.tenantId !== context.expectedTenantId) {
    addFinding(
      findings,
      VanStockReconErrorCode.TenantMismatch,
      `${linePath}.tenantId`,
      `Line tenantId '${String(line.tenantId)}' does not match expected '${context.expectedTenantId}'.`,
    );
  }
  if (line.vehicleRefId !== context.expectedVehicleRefId) {
    addFinding(
      findings,
      VanStockReconErrorCode.VehicleMismatch,
      `${linePath}.vehicleRefId`,
      `Line vehicleRefId '${String(line.vehicleRefId)}' does not match expected '${context.expectedVehicleRefId}'.`,
    );
  }
  if (!isSafeIdentifier(line.productId)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, `${linePath}.productId`, 'Invalid productId.');
  }
  if (!isNonEmptySafeString(line.skuCode, 64)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, `${linePath}.skuCode`, 'Invalid skuCode.');
  }
  if (!isSafeIdentifier(line.unitId)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, `${linePath}.unitId`, 'Invalid unitId.');
  }
  if (!VALID_DIMENSIONS.has(line.unitDimension)) {
    addFinding(
      findings,
      VanStockReconErrorCode.InvalidUnitDimension,
      `${linePath}.unitDimension`,
      `Invalid unitDimension '${String(line.unitDimension)}'.`,
    );
  }
  if (line.batchTraceabilityRequired === true && !isSafeIdentifier(line.batchId)) {
    addFinding(
      findings,
      VanStockReconErrorCode.BatchTraceabilityRequired,
      `${linePath}.batchId`,
      'batchId is required when batchTraceabilityRequired is true.',
    );
  } else if (line.batchId !== null && !isSafeIdentifier(line.batchId)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, `${linePath}.batchId`, 'Invalid batchId.');
  }
  if (line.expiryDateIso !== null && !isValidIsoDateOnly(line.expiryDateIso)) {
    addFinding(
      findings,
      VanStockReconErrorCode.ExpiryMismatch,
      `${linePath}.expiryDateIso`,
      'expiryDateIso must be null or valid YYYY-MM-DD.',
    );
  }
  if (!Array.isArray(line.sources)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, `${linePath}.sources`, 'sources must be an array.');
    return finalize(null as unknown as VanStockReconLineResult, findings);
  }
  if (line.sources.length > MAX_RECON_SOURCE_ENTRIES_PER_LINE) {
    addFinding(
      findings,
      VanStockReconErrorCode.LineLimitExceeded,
      `${linePath}.sources`,
      `sources exceeds max (${MAX_RECON_SOURCE_ENTRIES_PER_LINE}).`,
    );
    return finalize(null as unknown as VanStockReconLineResult, findings);
  }

  const discrepancies: VanStockDiscrepancyKind[] = [];
  const seenLocalSourceIds = new Set<string>();
  const authoritativeVersionByKey = new Map<string, { version: number; digest: string | null }>();

  let openingQty = 0n;
  let hasOpening = false;
  let confirmedLoadingQty = 0n;
  let verifiedReceiptsQty = 0n;
  let verifiedReturnsQty = 0n;
  let authIssuesQty = 0n;
  let authSalesQty = 0n;
  let otherVerifiedOutflowsQty = 0n;

  let declaredSalesQty = 0n;
  let declaredDeliveryOutcomeQty = 0n;
  let pendingReturnQty = 0n;
  let declaredDamageQty = 0n;
  let declaredLossQty = 0n;

  let observedPhysicalQty = 0n;
  let hasPhysicalCount = false;

  const requireEvidence = context.requireEvidenceOnAuthoritative !== false;

  for (let i = 0; i < line.sources.length; i += 1) {
    const src: VanStockReconSourceEntry = line.sources[i];
    const sp = `${linePath}.sources[${i}]`;

    if (!isSafeIdentifier(src.sourceRefId)) {
      addFinding(findings, VanStockReconErrorCode.MalformedInput, `${sp}.sourceRefId`, 'Invalid sourceRefId.');
      continue;
    }
    if (seenLocalSourceIds.has(src.sourceRefId) || seenGlobalSourceRefIds?.has(src.sourceRefId)) {
      addFinding(
        findings,
        VanStockReconErrorCode.DuplicateSourceRef,
        `${sp}.sourceRefId`,
        `Duplicate sourceRefId '${src.sourceRefId}' detected.`,
      );
      pushUniqueDiscrepancy(discrepancies, 'duplicate_source_declaration');
      continue;
    }
    seenLocalSourceIds.add(src.sourceRefId);
    seenGlobalSourceRefIds?.add(src.sourceRefId);

    if (src.isSuperseded || src.isReplayedDuplicate) {
      addFinding(
        findings,
        VanStockReconErrorCode.SupersededOrReplayedSource,
        sp,
        `Source '${src.sourceRefId}' is superseded or a replayed duplicate.`,
      );
      pushUniqueDiscrepancy(discrepancies, 'duplicate_source_declaration');
      continue;
    }

    if (src.tenantId !== line.tenantId) {
      addFinding(
        findings,
        VanStockReconErrorCode.TenantMismatch,
        `${sp}.tenantId`,
        `Source tenantId '${src.tenantId}' does not match line tenantId '${line.tenantId}'.`,
      );
    }
    if (src.vehicleRefId !== line.vehicleRefId) {
      addFinding(
        findings,
        VanStockReconErrorCode.VehicleMismatch,
        `${sp}.vehicleRefId`,
        `Source vehicleRefId '${src.vehicleRefId}' does not match line vehicleRefId '${line.vehicleRefId}'.`,
      );
    }
    if (src.productId !== line.productId) {
      addFinding(
        findings,
        VanStockReconErrorCode.ProductMismatch,
        `${sp}.productId`,
        `Source productId '${src.productId}' does not match line productId '${line.productId}'.`,
      );
    }
    if (src.batchId !== line.batchId) {
      addFinding(
        findings,
        VanStockReconErrorCode.BatchMismatch,
        `${sp}.batchId`,
        `Source batchId '${String(src.batchId)}' does not match line batchId '${String(line.batchId)}'.`,
      );
      pushUniqueDiscrepancy(discrepancies, 'batch_mismatch');
    }
    if (src.expiryDateIso !== line.expiryDateIso) {
      addFinding(
        findings,
        VanStockReconErrorCode.ExpiryMismatch,
        `${sp}.expiryDateIso`,
        `Source expiryDateIso '${String(src.expiryDateIso)}' does not match line '${String(line.expiryDateIso)}'.`,
      );
      pushUniqueDiscrepancy(discrepancies, 'expiry_discrepancy');
    }
    if (src.unitId !== line.unitId || src.unitDimension !== line.unitDimension) {
      addFinding(
        findings,
        VanStockReconErrorCode.UnitMismatch,
        `${sp}.unitId`,
        `Source unit (${src.unitId}/${src.unitDimension}) mismatches line unit (${line.unitId}/${line.unitDimension}).`,
      );
      pushUniqueDiscrepancy(discrepancies, 'unit_mismatch');
    }
    if (src.conditionBucket !== line.conditionBucket) {
      addFinding(
        findings,
        VanStockReconErrorCode.ConditionBucketConflict,
        `${sp}.conditionBucket`,
        `Source conditionBucket '${src.conditionBucket}' mismatches line '${line.conditionBucket}'.`,
      );
      if (src.conditionBucket === 'damaged' || line.conditionBucket === 'damaged') {
        pushUniqueDiscrepancy(discrepancies, 'damaged_stock_discrepancy');
      }
    }

    if (!(VAN_STOCK_SOURCE_KINDS as readonly string[]).includes(src.sourceKind)) {
      addFinding(
        findings,
        VanStockReconErrorCode.MalformedInput,
        `${sp}.sourceKind`,
        `Unsupported sourceKind '${String(src.sourceKind)}'.`,
      );
      continue;
    }
    if (!(VAN_STOCK_VERIFICATION_TIERS as readonly string[]).includes(src.verificationTier)) {
      addFinding(
        findings,
        VanStockReconErrorCode.MalformedInput,
        `${sp}.verificationTier`,
        `Unsupported verificationTier '${String(src.verificationTier)}'.`,
      );
      continue;
    }
    if (!isSafePositiveInt(src.sourceVersion)) {
      addFinding(
        findings,
        VanStockReconErrorCode.MalformedInput,
        `${sp}.sourceVersion`,
        'sourceVersion must be a positive safe integer.',
      );
    }
    if (!isValidIsoUtcTimestamp(src.observedAtUtc)) {
      addFinding(
        findings,
        VanStockReconErrorCode.InvalidTimestamp,
        `${sp}.observedAtUtc`,
        'observedAtUtc must be a valid ISO-8601 UTC timestamp.',
      );
    }

    // Quantity validation (strict BigInt only — never float or negative)
    if (typeof src.quantityScaled !== 'bigint') {
      addFinding(
        findings,
        VanStockReconErrorCode.InvalidQuantityType,
        `${sp}.quantityScaled`,
        'quantityScaled must be an exact BigInt ScaledQuantity.',
      );
      continue;
    }
    if (src.quantityScaled < 0n) {
      if (src.sourceKind === 'physical_count') {
        addFinding(
          findings,
          VanStockReconErrorCode.NegativePhysicalCount,
          `${sp}.quantityScaled`,
          'Physical count quantity must not be negative.',
        );
      } else {
        addFinding(
          findings,
          VanStockReconErrorCode.NegativeQuantityForbidden,
          `${sp}.quantityScaled`,
          'Source entry quantity must not be negative.',
        );
      }
      continue;
    }
    if (src.quantityScaled > MAX_RECON_SCALED_QUANTITY) {
      addFinding(
        findings,
        VanStockReconErrorCode.QuantityOverflow,
        `${sp}.quantityScaled`,
        'Source entry quantity exceeds MAX_RECON_SCALED_QUANTITY.',
      );
      continue;
    }

    // Evidence validation
    if (!Array.isArray(src.evidenceRefs)) {
      addFinding(findings, VanStockReconErrorCode.MalformedInput, `${sp}.evidenceRefs`, 'evidenceRefs must be an array.');
    } else {
      if (src.evidenceRefs.length > MAX_RECON_EVIDENCE_PER_SOURCE) {
        addFinding(
          findings,
          VanStockReconErrorCode.LineLimitExceeded,
          `${sp}.evidenceRefs`,
          `evidenceRefs exceeds max (${MAX_RECON_EVIDENCE_PER_SOURCE}).`,
        );
      }
      for (let e = 0; e < src.evidenceRefs.length; e += 1) {
        const ev = src.evidenceRefs[e];
        if (!isSafeIdentifier(ev.evidenceId) || !isSha256Hex(ev.digestSha256)) {
          addFinding(
            findings,
            VanStockReconErrorCode.MalformedInput,
            `${sp}.evidenceRefs[${e}]`,
            'Evidence ref requires safe evidenceId and lowercase SHA-256 hex digest.',
          );
        }
        if (ev.tenantId !== src.tenantId) {
          addFinding(
            findings,
            VanStockReconErrorCode.TenantMismatch,
            `${sp}.evidenceRefs[${e}].tenantId`,
            'Evidence tenantId does not match source tenantId.',
          );
        }
        if (!isValidIsoUtcTimestamp(ev.capturedAtUtc)) {
          addFinding(
            findings,
            VanStockReconErrorCode.InvalidTimestamp,
            `${sp}.evidenceRefs[${e}].capturedAtUtc`,
            'Evidence capturedAtUtc must be valid ISO-8601 UTC.',
          );
        }
      }
    }

    const isAuthKind = AUTHORITATIVE_EXPECTED_STOCK_SOURCE_KINDS.has(src.sourceKind);
    const hasEvidence = Array.isArray(src.evidenceRefs) && src.evidenceRefs.length > 0;

    if (isAuthKind && requireEvidence && !hasEvidence) {
      addFinding(
        findings,
        VanStockReconErrorCode.MissingEvidence,
        `${sp}.evidenceRefs`,
        `Authoritative source '${src.sourceKind}' requires at least one evidence reference.`,
      );
      pushUniqueDiscrepancy(discrepancies, 'missing_source_evidence');
    }

    // Delivery failure MUST NOT be treated as a physical stock return
    if (
      src.isDeliveryFailureOutcome === true &&
      (src.sourceKind === 'verified_customer_return' || src.sourceKind === 'verified_stock_receipt')
    ) {
      addFinding(
        findings,
        VanStockReconErrorCode.DeliveryFailureAsReturnForbidden,
        sp,
        'Failed delivery outcome must never be treated as a verified physical stock return.',
      );
      continue;
    }

    // Conflicting authoritative source versions for the same logical upstream identity
    if (isAuthKind && src.verificationTier === 'authoritative_confirmed') {
      const upstreamKey =
        src.vanLoadOrderId ??
        src.loadingTaskId ??
        src.mobileSalesOrderIntentId ??
        src.deliveryConfirmationId ??
        src.customerReturnId ??
        src.stockObservationId ??
        src.previousReconRunId ??
        null;
      if (upstreamKey) {
        const key = `${src.sourceKind}:${upstreamKey}`;
        const prev = authoritativeVersionByKey.get(key);
        const digest = src.authoritativeRefDigestSha256 ?? null;
        if (prev && (prev.version !== src.sourceVersion || prev.digest !== digest)) {
          addFinding(
            findings,
            VanStockReconErrorCode.ConflictingSourceVersions,
            sp,
            `Conflicting authoritative source versions for '${key}' (v${prev.version} vs v${src.sourceVersion}).`,
          );
          pushUniqueDiscrepancy(discrepancies, 'conflicting_authoritative_references');
        } else {
          authoritativeVersionByKey.set(key, { version: src.sourceVersion, digest });
        }
      }
    }

    // Strict separation: unverified declarations MUST NOT claim authoritative tier
    if (
      (src.sourceKind === 'mobile_sale_declaration' ||
        src.sourceKind === 'delivery_outcome_declaration' ||
        src.sourceKind === 'customer_return_declaration' ||
        src.sourceKind === 'damage_declaration' ||
        src.sourceKind === 'loss_declaration') &&
      src.verificationTier === 'authoritative_confirmed'
    ) {
      addFinding(
        findings,
        VanStockReconErrorCode.UnverifiedAsAuthoritative,
        `${sp}.verificationTier`,
        `Declaration source '${src.sourceKind}' cannot assert verificationTier 'authoritative_confirmed'.`,
      );
      pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
      continue;
    }

    // Accumulate strictly into authoritative vs declared vs physical buckets
    switch (src.sourceKind) {
      case 'opening_snapshot':
        if (src.verificationTier === 'authoritative_confirmed') {
          openingQty = safeAddBigInt(openingQty, src.quantityScaled, `${sp}.quantityScaled`, findings);
          hasOpening = true;
        } else {
          pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        }
        break;
      case 'warehouse_loading':
        if (src.verificationTier === 'authoritative_confirmed') {
          confirmedLoadingQty = safeAddBigInt(
            confirmedLoadingQty,
            src.quantityScaled,
            `${sp}.quantityScaled`,
            findings,
          );
        } else {
          pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        }
        break;
      case 'verified_stock_receipt':
        if (src.verificationTier === 'authoritative_confirmed') {
          verifiedReceiptsQty = safeAddBigInt(
            verifiedReceiptsQty,
            src.quantityScaled,
            `${sp}.quantityScaled`,
            findings,
          );
        } else {
          pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        }
        break;
      case 'verified_customer_return':
        if (src.verificationTier === 'authoritative_confirmed') {
          verifiedReturnsQty = safeAddBigInt(
            verifiedReturnsQty,
            src.quantityScaled,
            `${sp}.quantityScaled`,
            findings,
          );
        } else {
          pushUniqueDiscrepancy(discrepancies, 'return_verification_pending');
        }
        break;
      case 'authoritative_stock_issue':
        if (src.verificationTier === 'authoritative_confirmed') {
          authIssuesQty = safeAddBigInt(
            authIssuesQty,
            src.quantityScaled,
            `${sp}.quantityScaled`,
            findings,
          );
        } else {
          pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        }
        break;
      case 'authoritative_sales_consumption':
        if (src.verificationTier === 'authoritative_confirmed') {
          authSalesQty = safeAddBigInt(
            authSalesQty,
            src.quantityScaled,
            `${sp}.quantityScaled`,
            findings,
          );
        } else {
          pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        }
        break;
      case 'other_verified_outflow':
        if (src.verificationTier === 'authoritative_confirmed') {
          otherVerifiedOutflowsQty = safeAddBigInt(
            otherVerifiedOutflowsQty,
            src.quantityScaled,
            `${sp}.quantityScaled`,
            findings,
          );
        } else {
          pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        }
        break;
      case 'mobile_sale_declaration':
        declaredSalesQty = safeAddBigInt(
          declaredSalesQty,
          src.quantityScaled,
          `${sp}.quantityScaled`,
          findings,
        );
        pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        break;
      case 'delivery_outcome_declaration':
        declaredDeliveryOutcomeQty = safeAddBigInt(
          declaredDeliveryOutcomeQty,
          src.quantityScaled,
          `${sp}.quantityScaled`,
          findings,
        );
        pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        break;
      case 'customer_return_declaration':
        pendingReturnQty = safeAddBigInt(
          pendingReturnQty,
          src.quantityScaled,
          `${sp}.quantityScaled`,
          findings,
        );
        pushUniqueDiscrepancy(discrepancies, 'return_verification_pending');
        break;
      case 'damage_declaration':
        declaredDamageQty = safeAddBigInt(
          declaredDamageQty,
          src.quantityScaled,
          `${sp}.quantityScaled`,
          findings,
        );
        pushUniqueDiscrepancy(discrepancies, 'damaged_stock_discrepancy');
        break;
      case 'loss_declaration':
        declaredLossQty = safeAddBigInt(
          declaredLossQty,
          src.quantityScaled,
          `${sp}.quantityScaled`,
          findings,
        );
        pushUniqueDiscrepancy(discrepancies, 'unverified_movement');
        break;
      case 'physical_count':
        if (!hasEvidence && requireEvidence) {
          pushUniqueDiscrepancy(discrepancies, 'missing_source_evidence');
        }
        observedPhysicalQty = safeAddBigInt(
          observedPhysicalQty,
          src.quantityScaled,
          `${sp}.quantityScaled`,
          findings,
        );
        hasPhysicalCount = true;
        break;
      case 'previous_reconciliation_snapshot':
        // Reference-only lineage; does not double-count opening stock.
        break;
    }
  }

  if (line.conditionBucket === 'damaged' && hasPhysicalCount && observedPhysicalQty > 0n) {
    pushUniqueDiscrepancy(discrepancies, 'damaged_stock_discrepancy');
  }
  if (line.conditionBucket === 'expired' && hasPhysicalCount && observedPhysicalQty > 0n) {
    pushUniqueDiscrepancy(discrepancies, 'expiry_discrepancy');
  }

  const requireOpening = context.requireOpeningSnapshot !== false;
  const requirePhysical = context.requirePhysicalCount !== false;

  const expectedClosingQty: ScaledQuantity | null =
    !requireOpening || hasOpening
      ? asScaledQuantity(
          openingQty +
            confirmedLoadingQty +
            verifiedReceiptsQty +
            verifiedReturnsQty -
            authIssuesQty -
            authSalesQty -
            otherVerifiedOutflowsQty,
        )
      : null;

  const observedClosingQty: ScaledQuantity | null =
    !requirePhysical || hasPhysicalCount ? asScaledQuantity(observedPhysicalQty) : null;

  let varianceQty: ScaledQuantity | null = null;
  if (expectedClosingQty !== null && observedClosingQty !== null) {
    varianceQty = asScaledQuantity(observedClosingQty - expectedClosingQty);
    if (varianceQty === 0n) {
      pushUniqueDiscrepancy(discrepancies, 'exact_match');
    } else if (varianceQty < 0n) {
      pushUniqueDiscrepancy(discrepancies, 'shortage');
      pushUniqueDiscrepancy(discrepancies, 'unresolved_discrepancy');
    } else {
      pushUniqueDiscrepancy(discrepancies, 'surplus');
      pushUniqueDiscrepancy(discrepancies, 'unresolved_discrepancy');
    }
  } else {
    pushUniqueDiscrepancy(discrepancies, 'incomplete_reconciliation');
  }

  const nonExactCount = discrepancies.filter((d) => d !== 'exact_match').length;
  const isBalancedEvidence = varianceQty === 0n && nonExactCount === 0;

  let mapsToStatus: VanStockReconLineResult['mapsToVanStockReconciliationStatus'] = 'incomplete';
  let mapsToClassification: VanStockReconLineResult['mapsToClassification'] = 'incomplete';

  if (expectedClosingQty === null || observedClosingQty === null) {
    mapsToStatus = 'incomplete';
    mapsToClassification = 'incomplete';
  } else if (isBalancedEvidence) {
    mapsToStatus = 'balanced';
    mapsToClassification = 'balanced_evidence';
  } else if (varianceQty !== null && varianceQty < 0n) {
    mapsToStatus = 'unresolved_discrepancies';
    mapsToClassification = 'shortage_unresolved';
  } else if (varianceQty !== null && varianceQty > 0n) {
    mapsToStatus = 'unresolved_discrepancies';
    mapsToClassification = 'overage_unresolved';
  } else {
    mapsToStatus = 'unresolved_discrepancies';
    mapsToClassification = 'disputed_pending_review';
  }

  const result: VanStockReconLineResult = Object.freeze({
    lineId: line.lineId,
    tenantId: line.tenantId,
    vehicleRefId: line.vehicleRefId,
    productId: line.productId,
    skuCode: line.skuCode,
    batchId: line.batchId,
    expiryDateIso: line.expiryDateIso,
    unitId: line.unitId,
    unitDimension: line.unitDimension,
    conditionBucket: line.conditionBucket,
    openingStockQty: asScaledQuantity(openingQty),
    confirmedLoadingQty: asScaledQuantity(confirmedLoadingQty),
    verifiedStockReceiptsQty: asScaledQuantity(verifiedReceiptsQty),
    verifiedCustomerReturnsQty: asScaledQuantity(verifiedReturnsQty),
    authoritativeStockIssuesQty: asScaledQuantity(authIssuesQty),
    authoritativeSalesConsumptionQty: asScaledQuantity(authSalesQty),
    otherVerifiedOutflowsQty: asScaledQuantity(otherVerifiedOutflowsQty),
    declaredSalesQty: asScaledQuantity(declaredSalesQty),
    declaredDeliveryOutcomeQty: asScaledQuantity(declaredDeliveryOutcomeQty),
    pendingCustomerReturnQty: asScaledQuantity(pendingReturnQty),
    declaredDamageQty: asScaledQuantity(declaredDamageQty),
    declaredLossQty: asScaledQuantity(declaredLossQty),
    expectedClosingQty,
    observedPhysicalClosingQty: observedClosingQty,
    varianceQty,
    discrepancyClassifications: Object.freeze(discrepancies),
    isBalancedEvidence,
    mapsToVanStockReconciliationStatus: mapsToStatus,
    mapsToClassification,
    postsStockMovements: false as const,
    autoResolved: false as const,
  });

  return finalize(result, findings);
}

// ---------------------------------------------------------------------------
// 3. Full Reconciliation Session Validator & Evaluator
// ---------------------------------------------------------------------------

export function validateAndEvaluateVanStockReconSession(
  session: unknown,
  context: VanStockReconValidationContext,
): VanStockReconResult<VanStockReconSessionEvaluation> {
  const findings: VanStockReconFinding[] = [];
  if (!scanHostileInput(session, 'session', findings)) {
    return finalize(null as unknown as VanStockReconSessionEvaluation, findings);
  }
  if (!isRecord(session)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, 'session', 'Session must be an object.');
    return finalize(null as unknown as VanStockReconSessionEvaluation, findings);
  }

  const s = session as unknown as VanStockReconSessionRecord;

  if (s.contractVersion !== VAN_STOCK_RECON_CONTRACT_VERSION) {
    addFinding(
      findings,
      VanStockReconErrorCode.MalformedInput,
      'session.contractVersion',
      `contractVersion must equal '${VAN_STOCK_RECON_CONTRACT_VERSION}'.`,
    );
  }
  if (!isSafeIdentifier(s.sessionId) || !isSafeIdentifier(s.reconciliationId)) {
    addFinding(
      findings,
      VanStockReconErrorCode.MalformedInput,
      'session.sessionId',
      'sessionId and reconciliationId must be valid safe identifiers.',
    );
  }
  if (s.tenantId !== context.expectedTenantId) {
    addFinding(
      findings,
      VanStockReconErrorCode.TenantMismatch,
      'session.tenantId',
      `Session tenantId '${String(s.tenantId)}' does not match expected '${context.expectedTenantId}'.`,
    );
  }
  if (s.vehicleRefId !== context.expectedVehicleRefId) {
    addFinding(
      findings,
      VanStockReconErrorCode.VehicleMismatch,
      'session.vehicleRefId',
      `Session vehicleRefId '${String(s.vehicleRefId)}' does not match expected '${context.expectedVehicleRefId}'.`,
    );
  }
  if (!isSafeIdentifier(s.vanTripId)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, 'session.vanTripId', 'Invalid vanTripId.');
  }
  if (!isSafePositiveInt(s.version)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, 'session.version', 'version must be positive int.');
  }
  if (!(VAN_STOCK_RECON_LIFECYCLE_STATUSES as readonly string[]).includes(s.status)) {
    addFinding(
      findings,
      VanStockReconErrorCode.MalformedInput,
      'session.status',
      `Invalid status '${String(s.status)}'.`,
    );
  }
  if (s.preparedByActorKind === ActorKind.AiAgent) {
    addFinding(
      findings,
      VanStockReconErrorCode.AiActorForbidden,
      'session.preparedByActorKind',
      'AI agents are forbidden from preparing van stock reconciliations.',
    );
  } else if (
    s.preparedByActorKind !== ActorKind.HumanUser &&
    s.preparedByActorKind !== ActorKind.ServiceAccount
  ) {
    addFinding(
      findings,
      VanStockReconErrorCode.MalformedInput,
      'session.preparedByActorKind',
      `Invalid preparedByActorKind '${String(s.preparedByActorKind)}'.`,
    );
  }

  const openingMs = parseIsoUtcEpochMs(s.openingCapturedAtUtc);
  const closingMs = parseIsoUtcEpochMs(s.closingCapturedAtUtc);
  const asOfMs = parseIsoUtcEpochMs(context.currentAsOfUtc);
  if (openingMs === null || closingMs === null || asOfMs === null) {
    addFinding(
      findings,
      VanStockReconErrorCode.InvalidTimestamp,
      'session.timestamps',
      'openingCapturedAtUtc, closingCapturedAtUtc, and currentAsOfUtc must be valid ISO-8601 UTC.',
    );
  } else if (closingMs < openingMs) {
    addFinding(
      findings,
      VanStockReconErrorCode.InvalidChronology,
      'session.closingCapturedAtUtc',
      'closingCapturedAtUtc must not precede openingCapturedAtUtc.',
    );
  }

  if (s.previousSnapshotRef !== null && s.previousSnapshotRef !== undefined) {
    const prev = s.previousSnapshotRef;
    if (prev.tenantId !== s.tenantId) {
      addFinding(
        findings,
        VanStockReconErrorCode.TenantMismatch,
        'session.previousSnapshotRef.tenantId',
        'Previous snapshot tenantId does not match session tenantId.',
      );
    }
    if (prev.vehicleRefId !== s.vehicleRefId) {
      addFinding(
        findings,
        VanStockReconErrorCode.VehicleMismatch,
        'session.previousSnapshotRef.vehicleRefId',
        'Previous snapshot vehicleRefId does not match session vehicleRefId.',
      );
    }
    if (prev.isAuthoritativeStockSnapshot !== false) {
      addFinding(
        findings,
        VanStockReconErrorCode.NonClaimBoundaryBreach,
        'session.previousSnapshotRef.isAuthoritativeStockSnapshot',
        'Previous snapshot must never claim to be an authoritative stock snapshot.',
      );
    }
    const prevMs = parseIsoUtcEpochMs(prev.capturedAtUtc);
    if (prevMs === null) {
      addFinding(
        findings,
        VanStockReconErrorCode.InvalidTimestamp,
        'session.previousSnapshotRef.capturedAtUtc',
        'Previous snapshot capturedAtUtc must be valid ISO-8601 UTC.',
      );
    } else if (openingMs !== null && prevMs > openingMs) {
      addFinding(
        findings,
        VanStockReconErrorCode.InconsistentSnapshot,
        'session.previousSnapshotRef.capturedAtUtc',
        'Previous snapshot timestamp must not be after session openingCapturedAtUtc.',
      );
    }
    if (!isSha256Hex(prev.snapshotDigestSha256)) {
      addFinding(
        findings,
        VanStockReconErrorCode.InconsistentSnapshot,
        'session.previousSnapshotRef.snapshotDigestSha256',
        'Previous snapshot requires a valid SHA-256 hex digest.',
      );
    }
  }

  validateNonClaims(s.authorityNonClaims, 'session.authorityNonClaims', findings);

  if (!Array.isArray(s.lines)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, 'session.lines', 'lines must be an array.');
    return finalize(null as unknown as VanStockReconSessionEvaluation, findings);
  }
  if (s.lines.length > MAX_RECON_LINES) {
    addFinding(
      findings,
      VanStockReconErrorCode.LineLimitExceeded,
      'session.lines',
      `lines count exceeds max (${MAX_RECON_LINES}).`,
    );
    return finalize(null as unknown as VanStockReconSessionEvaluation, findings);
  }

  const seenLineIds = new Set<string>();
  const seenGlobalSourceIds = new Set<string>();
  const lineResults: VanStockReconLineResult[] = [];

  for (let i = 0; i < s.lines.length; i += 1) {
    const line = s.lines[i];
    if (seenLineIds.has(line.lineId)) {
      addFinding(
        findings,
        VanStockReconErrorCode.DuplicateLine,
        `session.lines[${i}].lineId`,
        `Duplicate reconciliation lineId '${line.lineId}'.`,
      );
      continue;
    }
    seenLineIds.add(line.lineId);

    const lr = computeVanStockReconLine(line, context, seenGlobalSourceIds, `session.lines[${i}]`);
    if (!lr.ok) {
      for (const f of lr.findings) findings.push(f);
    } else {
      lineResults.push(lr.value);
    }
  }

  if (findings.some((f) => f.severity === 'blocking')) {
    return finalize(null as unknown as VanStockReconSessionEvaluation, findings);
  }

  const summary = buildVanStockReconSummary(s.sessionId, s.tenantId, s.vehicleRefId, s.status, lineResults);

  return finalize(
    Object.freeze({
      session: s,
      lineResults: Object.freeze(lineResults),
      summary,
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 4. Reconciliation Transition Validator
// ---------------------------------------------------------------------------

export function validateVanStockReconTransition(
  request: unknown,
  expectedTenantId: string,
): VanStockReconResult<VanStockReconTransitionOutcome> {
  const findings: VanStockReconFinding[] = [];
  if (!scanHostileInput(request, 'request', findings)) {
    return finalize(null as unknown as VanStockReconTransitionOutcome, findings);
  }
  if (!isRecord(request)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, 'request', 'Request must be an object.');
    return finalize(null as unknown as VanStockReconTransitionOutcome, findings);
  }

  const req = request as unknown as TransitionVanStockReconRequest;

  if (!isSafeIdentifier(req.sessionId)) {
    addFinding(findings, VanStockReconErrorCode.MalformedInput, 'request.sessionId', 'Invalid sessionId.');
  }
  if (req.tenantId !== expectedTenantId) {
    addFinding(
      findings,
      VanStockReconErrorCode.TenantMismatch,
      'request.tenantId',
      `Transition tenantId '${String(req.tenantId)}' mismatches expected '${expectedTenantId}'.`,
    );
  }
  if (req.actorKind === ActorKind.AiAgent) {
    addFinding(
      findings,
      VanStockReconErrorCode.AiActorForbidden,
      'request.actorKind',
      'AI agents cannot transition van stock reconciliation sessions.',
    );
  }
  if (!VAN_STOCK_RECON_TRANSITION_ROLES.has(req.actorRole)) {
    addFinding(
      findings,
      VanStockReconErrorCode.UnauthorizedTransitionRole,
      'request.actorRole',
      `Role '${String(req.actorRole)}' is not authorized to transition reconciliations.`,
    );
  }
  if (!isNonEmptySafeString(req.reason)) {
    addFinding(
      findings,
      VanStockReconErrorCode.MissingTransitionReason,
      'request.reason',
      'Transition reason is required.',
    );
  }
  if (!isValidIsoUtcTimestamp(req.transitionAtUtc)) {
    addFinding(
      findings,
      VanStockReconErrorCode.InvalidTimestamp,
      'request.transitionAtUtc',
      'transitionAtUtc must be valid ISO-8601 UTC.',
    );
  }
  if (
    !isSafeNonNegativeInt(req.expectedVersion) ||
    !isSafeNonNegativeInt(req.currentVersion)
  ) {
    addFinding(
      findings,
      VanStockReconErrorCode.MalformedInput,
      'request.expectedVersion',
      'expectedVersion and currentVersion must be non-negative safe integers.',
    );
  } else if (req.expectedVersion !== req.currentVersion) {
    addFinding(
      findings,
      VanStockReconErrorCode.StaleVersion,
      'request.expectedVersion',
      `Stale version: expected ${req.expectedVersion}, current ${req.currentVersion}.`,
    );
  }

  if (VAN_STOCK_RECON_TERMINAL_STATUSES.has(req.fromStatus)) {
    addFinding(
      findings,
      VanStockReconErrorCode.TerminalStateLocked,
      'request.fromStatus',
      `Terminal status '${req.fromStatus}' cannot transition.`,
    );
  } else if (
    !(VAN_STOCK_RECON_LIFECYCLE_STATUSES as readonly string[]).includes(req.fromStatus) ||
    !VAN_STOCK_RECON_TRANSITION_RULES[req.fromStatus].includes(req.toStatus)
  ) {
    addFinding(
      findings,
      VanStockReconErrorCode.IllegalTransition,
      'request.toStatus',
      `Illegal transition from '${String(req.fromStatus)}' to '${String(req.toStatus)}'.`,
    );
  }

  if (
    req.toStatus === 'BALANCED_EVIDENCE' &&
    (req.hasUnresolvedDiscrepancies || req.hasIncompleteLines)
  ) {
    addFinding(
      findings,
      VanStockReconErrorCode.UnresolvedCannotBalance,
      'request.toStatus',
      'Cannot mark BALANCED_EVIDENCE while unresolved discrepancies or incomplete lines exist.',
    );
  }

  return finalize(
    Object.freeze({
      sessionId: req.sessionId,
      fromStatus: req.fromStatus,
      toStatus: req.toStatus,
      nextVersion: req.currentVersion + 1,
      isTerminalTarget: VAN_STOCK_RECON_TERMINAL_STATUSES.has(req.toStatus),
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 5. Deterministic Non-Mutating Summary Builder (No Mixed-Unit Aggregation)
// ---------------------------------------------------------------------------

export function buildVanStockReconSummary(
  sessionId: VanStockReconSessionRecord['sessionId'],
  tenantId: VanStockReconSessionRecord['tenantId'],
  vehicleRefId: VanStockReconSessionRecord['vehicleRefId'],
  overallStatus: VanStockReconLifecycleStatus,
  lineResults: readonly VanStockReconLineResult[],
): VanStockReconSummary {
  const counts: Record<VanStockDiscrepancyKind, number> = {
    exact_match: 0,
    shortage: 0,
    surplus: 0,
    unverified_movement: 0,
    missing_source_evidence: 0,
    duplicate_source_declaration: 0,
    batch_mismatch: 0,
    unit_mismatch: 0,
    expiry_discrepancy: 0,
    damaged_stock_discrepancy: 0,
    return_verification_pending: 0,
    conflicting_authoritative_references: 0,
    incomplete_reconciliation: 0,
    unresolved_discrepancy: 0,
  };

  let balancedLines = 0;
  let incompleteLines = 0;
  let discrepancyLines = 0;

  interface Acc {
    productId: VanStockReconLineResult['productId'];
    batchId: VanStockReconLineResult['batchId'];
    unitId: VanStockReconLineResult['unitId'];
    unitDimension: VanStockReconLineResult['unitDimension'];
    conditionBucket: VanStockReconLineResult['conditionBucket'];
    expectedSum: bigint | null;
    observedSum: bigint | null;
    varianceSum: bigint | null;
    lineCount: number;
    kinds: VanStockDiscrepancyKind[];
  }

  const groups = new Map<string, Acc>();

  for (const lr of lineResults) {
    if (lr.isBalancedEvidence) {
      balancedLines += 1;
    } else if (lr.expectedClosingQty === null || lr.observedPhysicalClosingQty === null) {
      incompleteLines += 1;
    } else {
      discrepancyLines += 1;
    }

    for (const d of lr.discrepancyClassifications) {
      if (Object.prototype.hasOwnProperty.call(counts, d)) {
        counts[d] += 1;
      }
    }

    // Group strictly by (productId, batchId, unitId, unitDimension, conditionBucket)
    // so incompatible units, batches, or conditions are NEVER silently aggregated.
    const key = `${lr.productId}|${lr.batchId ?? 'NO_BATCH'}|${lr.unitId}|${lr.unitDimension}|${lr.conditionBucket}`;
    let acc = groups.get(key);
    if (!acc) {
      acc = {
        productId: lr.productId,
        batchId: lr.batchId,
        unitId: lr.unitId,
        unitDimension: lr.unitDimension,
        conditionBucket: lr.conditionBucket,
        expectedSum: 0n,
        observedSum: 0n,
        varianceSum: 0n,
        lineCount: 0,
        kinds: [],
      };
      groups.set(key, acc);
    }
    acc.lineCount += 1;
    acc.expectedSum =
      acc.expectedSum !== null && lr.expectedClosingQty !== null
        ? acc.expectedSum + lr.expectedClosingQty
        : null;
    acc.observedSum =
      acc.observedSum !== null && lr.observedPhysicalClosingQty !== null
        ? acc.observedSum + lr.observedPhysicalClosingQty
        : null;
    acc.varianceSum =
      acc.varianceSum !== null && lr.varianceQty !== null
        ? acc.varianceSum + lr.varianceQty
        : null;
    for (const d of lr.discrepancyClassifications) {
      pushUniqueDiscrepancy(acc.kinds, d);
    }
  }

  const groupTotals: VanStockReconGroupTotal[] = [...groups.entries()]
    .sort(([a], [b]) => compareStringsLex(a, b))
    .map(([, acc]) =>
      Object.freeze({
        productId: acc.productId,
        batchId: acc.batchId,
        unitId: acc.unitId,
        unitDimension: acc.unitDimension,
        conditionBucket: acc.conditionBucket,
        expectedClosingQty: acc.expectedSum === null ? null : asScaledQuantity(acc.expectedSum),
        observedPhysicalClosingQty:
          acc.observedSum === null ? null : asScaledQuantity(acc.observedSum),
        varianceQty: acc.varianceSum === null ? null : asScaledQuantity(acc.varianceSum),
        lineCount: acc.lineCount,
        discrepancyKinds: Object.freeze(acc.kinds),
      }),
    );

  // Defensive check against unknown keys
  void VAN_STOCK_DISCREPANCY_KINDS;

  return Object.freeze({
    contractVersion: VAN_STOCK_RECON_CONTRACT_VERSION,
    sessionId,
    tenantId,
    vehicleRefId,
    totalLines: lineResults.length,
    balancedLines,
    incompleteLines,
    discrepancyLines,
    countsByDiscrepancyKind: Object.freeze(counts),
    groupTotals: Object.freeze(groupTotals),
    overallStatus,
    isAuthoritativeStockBalance: false as const,
    postsStockMovements: false as const,
    adjustsInventoryBalances: false as const,
    authorizesFinancialCharges: false as const,
    authorityNonClaims: VAN_STOCK_RECON_NON_CLAIMS,
  });
}
