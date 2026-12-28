/**
 * P7.07 — Deterministic Goods Receiving, Inspection & Discrepancy Governance Engine.
 *
 * Pure server-side workflow planning and validation engine.
 * - ZERO StockLedgerService calls or inventory mutations.
 * - ZERO database drivers, migrations, HTTP routes, or live posting.
 * - ZERO invented expiry windows, variance percentages, or supplier-return policies.
 * - Reuses P3.4 date/batch checks, P7.03 location eligibility, P7.04 exact BigInt
 *   package conversion, and P7.05 SHA-256 fingerprinting / hostile-input guards.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly enforced.
 */

import {
  compareIsoDateOnly,
  diffIsoDateDays,
  validateBatchNumber,
  validateIsoDateOnly,
} from '../../src/shared/batchInventory.ts';
import { INVENTORY_PERMISSIONS } from '../../src/shared/inventory.ts';
import { ActorKind, evaluateGovernanceGuard } from '../../src/shared/security.ts';
import {
  WarehouseLocationType,
  isLocationEligibleForDirectPlacement,
} from '../../src/shared/warehouseLocationContracts.ts';
import {
  ALLOWED_RECEIVING_PLAN_TRANSITIONS,
  MAX_RECEIVING_EVIDENCE_REFS,
  MAX_RECEIVING_LINES,
  RECEIVING_PLAN_TERMINALS,
  ReceivingDiscrepancyKind,
  ReceivingGovernanceErrorCode,
  WAREHOUSE_RECEIVING_CONTRACT_VERSION,
  WAREHOUSE_RECEIVING_NON_CLAIMS,
  type DiscrepancyResolutionDecision,
  type DiscrepancyResolutionRequest,
  type EvaluatedReceivingLine,
  type P33ReceivingLedgerHandoverIntent,
  type P33ReceivingLedgerHandoverLine,
  type ReceivingDiscrepancyRecord,
  type ReceivingPlanStatus,
  type ReceivingSessionPlanRequest,
  type ReceivingSessionPlanResult,
} from '../../src/shared/warehouseReceivingContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import { convertPackagesToScaledBaseExact } from '../../src/shared/warehouseStockDimensionValidators.ts';
import {
  UnavailableDurableIdempotencyAdapter,
  computeCanonicalRequestFingerprintSha256,
  evaluateIdempotencyDecision,
  scanUntrustedInput,
} from './reliabilityFoundation.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UNSIGNED_INT_PATTERN = /^\d+$/;

const FORBIDDEN_OBSERVATION_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'supplierid',
  'warehouseid',
  'expectedqtyscaled',
  'expectedqty',
  'actorid',
  'actorkind',
  'roleids',
  'permissions',
  'isapproved',
  'approvedby',
  'bypasssod',
  'bypassauth',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
]);

function isValidStrictId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    !CONTROL_CHAR_PATTERN.test(value) &&
    STRICT_ID_PATTERN.test(value)
  );
}

function parseNonNegScaled(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 24 || !UNSIGNED_INT_PATTERN.test(raw)) {
    return null;
  }
  return BigInt(raw);
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  for (const key of Reflect.ownKeys(value as object)) {
    const desc = Object.getOwnPropertyDescriptor(value as object, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function failPlan(
  request: Partial<ReceivingSessionPlanRequest>,
  code: ReceivingGovernanceErrorCode,
  reason: string,
): ReceivingSessionPlanResult {
  return deepFreeze({
    ok: false,
    code,
    reason,
    receivingSessionId: (request.receivingSessionId ?? 'unknown') as ReceivingSessionPlanRequest['receivingSessionId'],
    status: 'draft',
    requestHashSha256: null,
    idempotencyKey: request.idempotencyKey ?? '',
    lines: [],
    discrepancies: [],
    unresolvedDiscrepancyCount: 0,
    totalExpectedRemainingScaled: '0',
    totalObservedScaled: '0',
    totalAcceptedProposedScaled: '0',
    canProceedToAcceptanceGate: false,
    isAvailableInventory: false,
    isInventoryPosted: false,
    invokesStockLedgerService: false,
    warehousePostingEnabled: false,
  });
}

function checkAuthAndScope(
  req: Pick<ReceivingSessionPlanRequest, 'tenantContext' | 'principal' | 'warehouseAccessGrant'>,
  targetTenantId: string,
  warehouseId: string,
): { readonly ok: true } | { readonly ok: false; readonly code: ReceivingGovernanceErrorCode; readonly reason: string } {
  const tc = req.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return {
      ok: false,
      code: ReceivingGovernanceErrorCode.UnverifiedTenantContext,
      reason: 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
    };
  }
  if (!req.principal || req.principal.tenantId !== tc.tenantId || targetTenantId !== tc.tenantId) {
    return {
      ok: false,
      code: ReceivingGovernanceErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant receiving operation denied.',
    };
  }
  if (req.principal.actorKind === ActorKind.AiAgent) {
    return {
      ok: false,
      code: ReceivingGovernanceErrorCode.AiMutationForbidden,
      reason: 'AI actors are permanently prohibited from receiving acceptance or discrepancy resolution (NO_AI).',
    };
  }
  const gov = evaluateGovernanceGuard({
    principal: req.principal,
    targetTenantId: tc.tenantId,
    requiredPermission: INVENTORY_PERMISSIONS.WRITE,
    isStateMutating: true,
  });
  if (!gov.allowed) {
    return {
      ok: false,
      code: ReceivingGovernanceErrorCode.PermissionDenied,
      reason: gov.reason,
    };
  }
  const grant = req.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return {
      ok: false,
      code: ReceivingGovernanceErrorCode.WarehouseAccessUnavailable,
      reason: 'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    };
  }
  if (grant.tenantId !== tc.tenantId) {
    return {
      ok: false,
      code: ReceivingGovernanceErrorCode.CrossTenantDenied,
      reason: 'WarehouseAccessGrant tenant mismatch.',
    };
  }
  if (!grant.allowedWarehouseIds.includes(warehouseId as ReceivingSessionPlanRequest['expectedDelivery']['warehouseId'])) {
    return {
      ok: false,
      code: ReceivingGovernanceErrorCode.WarehouseAccessDenied,
      reason: `Actor is not authorized for receiving warehouse "${warehouseId}".`,
    };
  }
  return { ok: true };
}

/**
 * Deterministic receiving session planner & inspection/discrepancy classifier.
 * Never mutates P3.3 stock ledger, never treats received-but-unposted stock as
 * available, and never silently converts discrepancies into accepted quantities.
 */
export function planAndValidateReceivingSession(
  request: ReceivingSessionPlanRequest,
): ReceivingSessionPlanResult {
  if (!request || typeof request !== 'object') {
    return failPlan({}, ReceivingGovernanceErrorCode.MalformedInput, 'Request must be an object.');
  }

  // 1. Hostile-input & forged client override scan on untrusted observation payloads
  const obsScan = scanUntrustedInput(
    request.observations,
    FORBIDDEN_OBSERVATION_KEYS,
    ReceivingGovernanceErrorCode.ForgedClientClaim as unknown as WarehouseReliabilityErrorCode,
  );
  if (!obsScan.ok) {
    return failPlan(
      request,
      obsScan.code === WarehouseReliabilityErrorCode.HostileInput
        ? ReceivingGovernanceErrorCode.HostileInput
        : ReceivingGovernanceErrorCode.ForgedClientClaim,
      obsScan.reason ?? 'Hostile or forged observation payload rejected.',
    );
  }

  // 2. Validate strict IDs & inspection date (no system clock)
  if (
    !isValidStrictId(request.receivingSessionId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.correlationId)
  ) {
    return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, 'Invalid session, operation, correlation, or idempotency identifier.');
  }
  const dateCheck = validateIsoDateOnly(request.inspectionDateIso, 'inspectionDateIso');
  if (!dateCheck.valid) {
    return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, dateCheck.message);
  }
  if (
    request.nearExpiryThresholdDaysPolicy !== null &&
    (typeof request.nearExpiryThresholdDaysPolicy !== 'number' ||
      !Number.isSafeInteger(request.nearExpiryThresholdDaysPolicy) ||
      request.nearExpiryThresholdDaysPolicy <= 0 ||
      request.nearExpiryThresholdDaysPolicy > 3650)
  ) {
    return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, 'nearExpiryThresholdDaysPolicy must be null or a positive safe integer (1-3650).');
  }

  // 3. Validate expected delivery snapshot & supplier/warehouse ownership
  const exp = request.expectedDelivery;
  if (!exp || !isValidStrictId(exp.expectedDeliveryRefId) || !isValidStrictId(exp.purchaseOrderId)) {
    return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, 'Valid expectedDeliveryRefId and purchaseOrderId are required.');
  }
  if (!isValidStrictId(exp.supplierId)) {
    return failPlan(request, ReceivingGovernanceErrorCode.InvalidSupplierRef, 'Invalid supplierId on expectedDelivery.');
  }
  if (!isValidStrictId(exp.warehouseId)) {
    return failPlan(request, ReceivingGovernanceErrorCode.InvalidWarehouseRef, 'Invalid warehouseId on expectedDelivery.');
  }
  const authCheck = checkAuthAndScope(request, exp.tenantId, exp.warehouseId);
  if (!authCheck.ok) {
    return failPlan(request, authCheck.code, authCheck.reason);
  }

  // 4. Validate receiving location ownership & direct-placement eligibility (P7.03)
  const loc = request.receivingLocation;
  if (!loc || !loc.identity || !loc.lifecycle || loc.identity.tenantId !== exp.tenantId || loc.identity.warehouseId !== exp.warehouseId) {
    return failPlan(
      request,
      ReceivingGovernanceErrorCode.InvalidLocation,
      'Receiving location tenantId/warehouseId must match expected delivery.',
    );
  }
  if (
    !isLocationEligibleForDirectPlacement(loc) ||
    (loc.identity.type !== WarehouseLocationType.Receiving && loc.identity.type !== WarehouseLocationType.Storage)
  ) {
    return failPlan(
      request,
      ReceivingGovernanceErrorCode.InvalidLocation,
      `Location "${loc.identity.locationId}" (${loc.identity.type}/${loc.lifecycle.status}) is not eligible for goods receiving.`,
    );
  }

  // 5. Validate collection bounds and duplicate expected lines
  if (!Array.isArray(exp.expectedLines) || exp.expectedLines.length === 0 || exp.expectedLines.length > MAX_RECEIVING_LINES) {
    return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, `expectedLines must contain 1-${MAX_RECEIVING_LINES} lines.`);
  }
  if (!Array.isArray(request.observations) || request.observations.length === 0 || request.observations.length > MAX_RECEIVING_LINES) {
    return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, `observations must contain 1-${MAX_RECEIVING_LINES} lines.`);
  }

  const expectedById = new Map<string, (typeof exp.expectedLines)[number]>();
  for (const line of exp.expectedLines) {
    if (!isValidStrictId(line.expectedLineId) || !isValidStrictId(line.productId) || !isValidStrictId(line.baseUnitId)) {
      return failPlan(request, ReceivingGovernanceErrorCode.InvalidProductRef, 'Invalid expected line ID, productId, or baseUnitId.');
    }
    if (expectedById.has(line.expectedLineId)) {
      return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, `Duplicate expectedLineId "${line.expectedLineId}".`);
    }
    const expQty = parseNonNegScaled(line.expectedQtyScaled);
    const priorQty = parseNonNegScaled(line.priorReceivedAcceptedScaled);
    if (expQty === null || expQty <= 0n || priorQty === null || priorQty > expQty) {
      return failPlan(request, ReceivingGovernanceErrorCode.QuantityConservationViolated, `Invalid expected/prior quantities on line "${line.expectedLineId}".`);
    }
    if (priorQty > 0n && !exp.allowPartialReceipt) {
      return failPlan(request, ReceivingGovernanceErrorCode.PartialReceiptDisabled, `Prior receipts exist on line "${line.expectedLineId}" but allowPartialReceipt is false.`);
    }
    expectedById.set(line.expectedLineId, line);
  }

  const priorDiscrepancyMap = new Map<string, ReceivingDiscrepancyRecord>();
  for (const existing of request.existingDiscrepancies ?? []) {
    priorDiscrepancyMap.set(existing.discrepancyId, existing);
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.receiving.plan', {
    receivingSessionId: request.receivingSessionId,
    expectedDeliveryRefId: exp.expectedDeliveryRefId,
    inspectionDateIso: request.inspectionDateIso,
    observations: request.observations,
  });
  if (!fp.ok) {
    return failPlan(request, ReceivingGovernanceErrorCode.HostileInput, fp.reason);
  }

  const evaluatedLines: EvaluatedReceivingLine[] = [];
  const discrepancies: ReceivingDiscrepancyRecord[] = [];
  const seenObsLines = new Set<string>();
  let totalExpectedRemaining = 0n;
  let totalObserved = 0n;
  let totalAcceptedProposed = 0n;

  const pushDiscrepancy = (
    expectedLineId: string,
    kind: ReceivingDiscrepancyKind,
    quantityScaled: string | null,
    detail: string,
    evidenceRefs: readonly string[],
  ) => {
    const discId = `${request.receivingSessionId}:${expectedLineId}:${kind}`;
    const existing = priorDiscrepancyMap.get(discId);
    if (existing) {
      discrepancies.push(existing);
      return;
    }
    discrepancies.push({
      discrepancyId: discId,
      expectedLineId,
      kind,
      quantityScaled,
      detail,
      evidenceRefs: evidenceRefs.slice(0, MAX_RECEIVING_EVIDENCE_REFS),
      resolutionStatus: 'unresolved',
      initiatorActorId: request.principal.actorId,
      resolvedByActorId: null,
      approvalRefId: null,
    });
  };

  // 6. Line-by-line exact BigInt conversion, conservation & 9-category discrepancy detection
  for (const obs of request.observations) {
    const expLine = expectedById.get(obs.expectedLineId);
    if (!expLine) {
      return failPlan(request, ReceivingGovernanceErrorCode.InvalidProductRef, `Observation references unknown expectedLineId "${obs.expectedLineId}".`);
    }
    if (seenObsLines.has(obs.expectedLineId)) {
      return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, `Duplicate observation for expectedLineId "${obs.expectedLineId}".`);
    }
    seenObsLines.add(obs.expectedLineId);

    if (!isValidStrictId(obs.observedProductId)) {
      return failPlan(request, ReceivingGovernanceErrorCode.InvalidProductRef, `Invalid observedProductId on line "${obs.expectedLineId}".`);
    }
    if (
      !Array.isArray(obs.evidenceRefs) ||
      obs.evidenceRefs.length > MAX_RECEIVING_EVIDENCE_REFS ||
      !obs.evidenceRefs.every((r: unknown) => isValidStrictId(r))
    ) {
      return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, `Invalid evidenceRefs on line "${obs.expectedLineId}".`);
    }

    // Exact observed quantity via P7.04 rational package conversion when provided
    let observedQty: bigint;
    if (obs.packageCount !== null || obs.baseQtyPerPackage !== null) {
      if (obs.packageCount === null || obs.baseQtyPerPackage === null) {
        return failPlan(request, ReceivingGovernanceErrorCode.InvalidConversion, `Both packageCount and baseQtyPerPackage must be provided together on line "${obs.expectedLineId}".`);
      }
      const conv = convertPackagesToScaledBaseExact(obs.packageCount, obs.baseQtyPerPackage);
      if (!conv.valid || !conv.value) {
        return failPlan(request, ReceivingGovernanceErrorCode.InvalidConversion, conv.findings[0]?.message ?? 'Exact package conversion failed.');
      }
      observedQty = BigInt(conv.value.baseQtyScaled);
    } else {
      const parsedObs = parseNonNegScaled(obs.observedQtyScaled);
      if (parsedObs === null) {
        return failPlan(request, ReceivingGovernanceErrorCode.InvalidConversion, `Invalid observedQtyScaled on line "${obs.expectedLineId}".`);
      }
      observedQty = parsedObs;
    }

    const damagedQty = parseNonNegScaled(obs.damagedQtyScaled);
    const expiredQty = parseNonNegScaled(obs.expiredQtyScaled);
    const wrongItemQty = parseNonNegScaled(obs.rejectedWrongItemQtyScaled);
    const acceptedProposed = parseNonNegScaled(obs.acceptedProposedQtyScaled);
    if (damagedQty === null || expiredQty === null || wrongItemQty === null || acceptedProposed === null) {
      return failPlan(request, ReceivingGovernanceErrorCode.QuantityConservationViolated, `Invalid disposition quantities on line "${obs.expectedLineId}".`);
    }

    const accountedTotal = acceptedProposed + damagedQty + expiredQty + wrongItemQty;
    if (accountedTotal > observedQty) {
      return failPlan(
        request,
        ReceivingGovernanceErrorCode.QuantityConservationViolated,
        `Line "${obs.expectedLineId}" accepted+damaged+expired+rejected (${accountedTotal}) exceeds observed (${observedQty}).`,
      );
    }

    const expQty = BigInt(expLine.expectedQtyScaled);
    const priorQty = BigInt(expLine.priorReceivedAcceptedScaled);
    const remainingExpected = expQty - priorQty;
    const unexplainedVariance = observedQty - accountedTotal;
    const lineKinds: ReceivingDiscrepancyKind[] = [];

    // Partial receipt policy enforcement
    if (!exp.allowPartialReceipt && observedQty < remainingExpected) {
      return failPlan(
        request,
        ReceivingGovernanceErrorCode.PartialReceiptDisabled,
        `Partial receipt (${observedQty} < ${remainingExpected}) is disallowed on line "${obs.expectedLineId}".`,
      );
    }

    // Wrong product
    if (obs.observedProductId !== expLine.productId) {
      lineKinds.push(ReceivingDiscrepancyKind.WrongProduct);
      pushDiscrepancy(
        obs.expectedLineId,
        ReceivingDiscrepancyKind.WrongProduct,
        observedQty.toString(),
        `Expected product "${expLine.productId}", observed "${obs.observedProductId}".`,
        obs.evidenceRefs,
      );
    }

    // Wrong packaging
    if (expLine.expectedPackagingId !== null && obs.observedPackagingId !== expLine.expectedPackagingId) {
      lineKinds.push(ReceivingDiscrepancyKind.WrongPackaging);
      pushDiscrepancy(
        obs.expectedLineId,
        ReceivingDiscrepancyKind.WrongPackaging,
        observedQty.toString(),
        `Expected packaging "${expLine.expectedPackagingId}", observed "${obs.observedPackagingId ?? 'none'}".`,
        obs.evidenceRefs,
      );
    }

    // Short / Excess quantity
    if (observedQty < remainingExpected) {
      lineKinds.push(ReceivingDiscrepancyKind.ShortQuantity);
      pushDiscrepancy(
        obs.expectedLineId,
        ReceivingDiscrepancyKind.ShortQuantity,
        (remainingExpected - observedQty).toString(),
        `Short receipt: observed ${observedQty}, remaining expected ${remainingExpected}.`,
        obs.evidenceRefs,
      );
    } else if (observedQty > remainingExpected) {
      lineKinds.push(ReceivingDiscrepancyKind.ExcessQuantity);
      pushDiscrepancy(
        obs.expectedLineId,
        ReceivingDiscrepancyKind.ExcessQuantity,
        (observedQty - remainingExpected).toString(),
        `Excess receipt: observed ${observedQty}, remaining expected ${remainingExpected}.`,
        obs.evidenceRefs,
      );
    }

    // Damaged goods
    if (damagedQty > 0n) {
      lineKinds.push(ReceivingDiscrepancyKind.DamagedGoods);
      pushDiscrepancy(
        obs.expectedLineId,
        ReceivingDiscrepancyKind.DamagedGoods,
        damagedQty.toString(),
        `Damaged goods observed: ${damagedQty}.`,
        obs.evidenceRefs,
      );
    }

    // Missing documentation
    if (exp.documentationCompleteRequired && !obs.documentationProvided) {
      lineKinds.push(ReceivingDiscrepancyKind.MissingDocumentation);
      pushDiscrepancy(
        obs.expectedLineId,
        ReceivingDiscrepancyKind.MissingDocumentation,
        null,
        `Required receiving documentation missing for line "${obs.expectedLineId}".`,
        obs.evidenceRefs,
      );
    }

    // Batch & Expiry checks
    let normalizedObsBatch: string | null = null;
    if (expLine.requiresBatchAndExpiry) {
      if (obs.observedBatchNumber === null || obs.observedExpiryDate === null) {
        lineKinds.push(ReceivingDiscrepancyKind.BatchOrExpiryMismatch);
        pushDiscrepancy(
          obs.expectedLineId,
          ReceivingDiscrepancyKind.BatchOrExpiryMismatch,
          null,
          'Batch number and expiry date are required for this line.',
          obs.evidenceRefs,
        );
      }
    }
    if (obs.observedBatchNumber !== null) {
      const bnRes = validateBatchNumber(obs.observedBatchNumber);
      if (!bnRes.valid) {
        return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, bnRes.message);
      }
      normalizedObsBatch = bnRes.value.normalizedBatchNumber;
      if (expLine.expectedBatchNumber !== null) {
        const expBnRes = validateBatchNumber(expLine.expectedBatchNumber);
        if (expBnRes.valid && expBnRes.value.normalizedBatchNumber !== normalizedObsBatch) {
          lineKinds.push(ReceivingDiscrepancyKind.BatchOrExpiryMismatch);
          pushDiscrepancy(
            obs.expectedLineId,
            ReceivingDiscrepancyKind.BatchOrExpiryMismatch,
            observedQty.toString(),
            `Batch mismatch: expected "${expLine.expectedBatchNumber}", observed "${obs.observedBatchNumber}".`,
            obs.evidenceRefs,
          );
        }
      }
    }

    if (obs.observedExpiryDate !== null) {
      const expDateCheck = validateIsoDateOnly(obs.observedExpiryDate, 'observedExpiryDate');
      if (!expDateCheck.valid) {
        return failPlan(request, ReceivingGovernanceErrorCode.MalformedInput, expDateCheck.message);
      }
      if (expLine.expectedExpiryDate !== null && expLine.expectedExpiryDate !== obs.observedExpiryDate) {
        lineKinds.push(ReceivingDiscrepancyKind.BatchOrExpiryMismatch);
        pushDiscrepancy(
          obs.expectedLineId,
          ReceivingDiscrepancyKind.BatchOrExpiryMismatch,
          observedQty.toString(),
          `Expiry mismatch: expected "${expLine.expectedExpiryDate}", observed "${obs.observedExpiryDate}".`,
          obs.evidenceRefs,
        );
      }
      const isExpiredByDate = compareIsoDateOnly(obs.observedExpiryDate, request.inspectionDateIso) <= 0;
      if (isExpiredByDate || expiredQty > 0n) {
        lineKinds.push(ReceivingDiscrepancyKind.ExpiredGoods);
        pushDiscrepancy(
          obs.expectedLineId,
          ReceivingDiscrepancyKind.ExpiredGoods,
          (expiredQty > 0n ? expiredQty : observedQty).toString(),
          `Expired goods detected (expiry "${obs.observedExpiryDate}", inspection "${request.inspectionDateIso}").`,
          obs.evidenceRefs,
        );
      } else if (request.nearExpiryThresholdDaysPolicy !== null) {
        // Near-expiry ONLY emitted when caller supplies an explicit policy window
        const daysRemaining = diffIsoDateDays(request.inspectionDateIso, obs.observedExpiryDate);
        if (daysRemaining <= request.nearExpiryThresholdDaysPolicy) {
          lineKinds.push(ReceivingDiscrepancyKind.NearExpiryGoods);
          pushDiscrepancy(
            obs.expectedLineId,
            ReceivingDiscrepancyKind.NearExpiryGoods,
            observedQty.toString(),
            `Near-expiry under explicit ${request.nearExpiryThresholdDaysPolicy}-day policy (${daysRemaining} days remaining).`,
            obs.evidenceRefs,
          );
        }
      }
    } else if (expiredQty > 0n) {
      lineKinds.push(ReceivingDiscrepancyKind.ExpiredGoods);
      pushDiscrepancy(
        obs.expectedLineId,
        ReceivingDiscrepancyKind.ExpiredGoods,
        expiredQty.toString(),
        `Expired goods reported: ${expiredQty}.`,
        obs.evidenceRefs,
      );
    }

    // Discrepancies cannot silently become accepted stock
    if (
      (lineKinds.includes(ReceivingDiscrepancyKind.WrongProduct) ||
        lineKinds.includes(ReceivingDiscrepancyKind.ExpiredGoods) && acceptedProposed === observedQty) &&
      acceptedProposed > 0n
    ) {
      return failPlan(
        request,
        ReceivingGovernanceErrorCode.QuantityConservationViolated,
        `Discrepant wrong-product or fully expired goods on line "${obs.expectedLineId}" cannot be proposed as accepted.`,
      );
    }

    totalExpectedRemaining += remainingExpected;
    totalObserved += observedQty;
    totalAcceptedProposed += acceptedProposed;

    evaluatedLines.push({
      expectedLineId: obs.expectedLineId,
      productId: expLine.productId,
      baseUnitId: expLine.baseUnitId,
      expectedQtyScaled: expQty.toString(),
      priorReceivedAcceptedScaled: priorQty.toString(),
      remainingExpectedScaled: remainingExpected.toString(),
      observedQtyScaled: observedQty.toString(),
      damagedQtyScaled: damagedQty.toString(),
      expiredQtyScaled: expiredQty.toString(),
      rejectedWrongItemQtyScaled: wrongItemQty.toString(),
      acceptedProposedQtyScaled: acceptedProposed.toString(),
      unexplainedVarianceScaled: unexplainedVariance.toString(),
      batchId: obs.batchId,
      observedBatchNumber: normalizedObsBatch,
      observedExpiryDate: obs.observedExpiryDate,
      receivingLocationId: loc.identity.locationId,
      discrepancyKinds: lineKinds,
      isAvailableInventory: false,
    });
  }

  const unresolvedCount = discrepancies.filter((d) => d.resolutionStatus === 'unresolved').length;
  const status: ReceivingPlanStatus = unresolvedCount > 0 ? 'discrepancy' : 'inspected';

  return deepFreeze({
    ok: true,
    code: null,
    reason:
      unresolvedCount > 0
        ? `Receiving inspected with ${unresolvedCount} unresolved discrepancy(ies); acceptance blocked until resolved.`
        : 'Receiving inspected cleanly (unposted; NOT available inventory).',
    receivingSessionId: request.receivingSessionId,
    status,
    requestHashSha256: fp.digestSha256,
    idempotencyKey: request.idempotencyKey,
    lines: evaluatedLines,
    discrepancies,
    unresolvedDiscrepancyCount: unresolvedCount,
    totalExpectedRemainingScaled: totalExpectedRemaining.toString(),
    totalObservedScaled: totalObserved.toString(),
    totalAcceptedProposedScaled: totalAcceptedProposed.toString(),
    canProceedToAcceptanceGate: unresolvedCount === 0 && totalAcceptedProposed > 0n,
    isAvailableInventory: false,
    isInventoryPosted: false,
    invokesStockLedgerService: false,
    warehousePostingEnabled: false,
  });
}

/**
 * Evaluates a discrepancy resolution with strict SoD, NO_AI, RBAC, warehouse
 * allowlist, evidence, and approval-ref enforcement. Never executes supplier
 * returns, write-offs, or stock adjustments.
 */
export function evaluateDiscrepancyResolution(
  request: DiscrepancyResolutionRequest,
): DiscrepancyResolutionDecision {
  const auth = checkAuthAndScope(request, request.tenantContext?.tenantId ?? '', request.warehouseId);
  if (!auth.ok) {
    return deepFreeze({
      allowed: false,
      code: auth.code,
      reason: auth.reason,
      updatedDiscrepancy: null,
      executesSupplierReturnOrWriteOff: false,
      mutatesStockLedger: false,
    });
  }
  if (!isValidStrictId(request.initiatorActorId)) {
    return deepFreeze({
      allowed: false,
      code: ReceivingGovernanceErrorCode.SodViolation,
      reason: 'initiatorActorId is required for Separation of Duties check.',
      updatedDiscrepancy: null,
      executesSupplierReturnOrWriteOff: false,
      mutatesStockLedger: false,
    });
  }
  if (request.initiatorActorId === request.principal.actorId) {
    return deepFreeze({
      allowed: false,
      code: ReceivingGovernanceErrorCode.SodViolation,
      reason: 'Self-resolution denied: resolver cannot equal discrepancy initiator (SoD).',
      updatedDiscrepancy: null,
      executesSupplierReturnOrWriteOff: false,
      mutatesStockLedger: false,
    });
  }
  if (!isValidStrictId(request.approvalRefId)) {
    return deepFreeze({
      allowed: false,
      code: ReceivingGovernanceErrorCode.MissingApprovalEvidence,
      reason: 'Discrepancy resolution requires a valid approvalRefId.',
      updatedDiscrepancy: null,
      executesSupplierReturnOrWriteOff: false,
      mutatesStockLedger: false,
    });
  }
  if (
    !Array.isArray(request.evidenceRefs) ||
    request.evidenceRefs.length === 0 ||
    !request.evidenceRefs.every((r) => isValidStrictId(r))
  ) {
    return deepFreeze({
      allowed: false,
      code: ReceivingGovernanceErrorCode.MissingEvidence,
      reason: 'At least one valid evidenceRef is required to resolve a discrepancy.',
      updatedDiscrepancy: null,
      executesSupplierReturnOrWriteOff: false,
      mutatesStockLedger: false,
    });
  }
  if (typeof request.reason !== 'string' || request.reason.trim().length === 0 || request.reason.length > 512) {
    return deepFreeze({
      allowed: false,
      code: ReceivingGovernanceErrorCode.MissingEvidence,
      reason: 'A non-empty bounded reason (1-512 chars) is required.',
      updatedDiscrepancy: null,
      executesSupplierReturnOrWriteOff: false,
      mutatesStockLedger: false,
    });
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Discrepancy marked "${request.targetResolution}" (no automatic supplier return, write-off, or stock adjustment executed).`,
    updatedDiscrepancy: {
      ...request.discrepancy,
      resolutionStatus: request.targetResolution,
      evidenceRefs: [...new Set([...request.discrepancy.evidenceRefs, ...request.evidenceRefs])],
      resolvedByActorId: request.principal.actorId,
      approvalRefId: request.approvalRefId,
    },
    executesSupplierReturnOrWriteOff: false,
    mutatesStockLedger: false,
  });
}

/**
 * Validates explicit receiving plan state transitions (`draft -> submitted ->
 * inspected -> discrepancy | accepted_pending_posting -> closed`, `cancelled`).
 */
export function evaluateReceivingPlanTransition(params: {
  readonly currentStatus: ReceivingPlanStatus;
  readonly targetStatus: ReceivingPlanStatus;
  readonly unresolvedDiscrepancyCount: number;
  readonly hasApprovalRef: boolean;
}): { readonly allowed: boolean; readonly code: ReceivingGovernanceErrorCode | null; readonly reason: string } {
  if (RECEIVING_PLAN_TERMINALS.has(params.currentStatus)) {
    return deepFreeze({
      allowed: false,
      code: ReceivingGovernanceErrorCode.TerminalStateLocked,
      reason: `Terminal receiving state "${params.currentStatus}" cannot be mutated.`,
    });
  }
  const legalTargets = ALLOWED_RECEIVING_PLAN_TRANSITIONS[params.currentStatus];
  if (!legalTargets || !legalTargets.includes(params.targetStatus)) {
    return deepFreeze({
      allowed: false,
      code: ReceivingGovernanceErrorCode.IllegalTransition,
      reason: `Illegal receiving plan transition "${params.currentStatus}" -> "${params.targetStatus}".`,
    });
  }
  if (params.targetStatus === 'accepted_pending_posting') {
    if (params.unresolvedDiscrepancyCount > 0) {
      return deepFreeze({
        allowed: false,
        code: ReceivingGovernanceErrorCode.UnresolvedDiscrepanciesBlock,
        reason: `Cannot accept receiving session while ${params.unresolvedDiscrepancyCount} discrepancy(ies) remain unresolved.`,
      });
    }
    if (!params.hasApprovalRef) {
      return deepFreeze({
        allowed: false,
        code: ReceivingGovernanceErrorCode.MissingApprovalEvidence,
        reason: 'Transition to accepted_pending_posting requires an approval reference.',
      });
    }
  }
  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Legal receiving transition "${params.currentStatus}" -> "${params.targetStatus}" (unposted).`,
  });
}

/**
 * Constructs a future P3.3 StockLedgerService handover intent WITHOUT posting.
 * Fails closed on unresolved discrepancies, zero accepted qty, or missing digest.
 */
export function buildP33ReceivingLedgerHandoverIntent(params: {
  readonly plan: ReceivingSessionPlanResult;
  readonly expectedDeliveryRefId: string;
  readonly purchaseOrderId: ReceivingSessionPlanRequest['expectedDelivery']['purchaseOrderId'];
  readonly tenantId: ReceivingSessionPlanRequest['expectedDelivery']['tenantId'];
  readonly supplierId: ReceivingSessionPlanRequest['expectedDelivery']['supplierId'];
  readonly warehouseId: ReceivingSessionPlanRequest['expectedDelivery']['warehouseId'];
}):
  | { readonly ok: true; readonly intent: P33ReceivingLedgerHandoverIntent }
  | { readonly ok: false; readonly code: ReceivingGovernanceErrorCode; readonly reason: string } {
  if (!params.plan.ok || !params.plan.requestHashSha256) {
    return deepFreeze({
      ok: false,
      code: ReceivingGovernanceErrorCode.MalformedInput,
      reason: 'Handover intent requires a valid receiving plan with SHA-256 digest.',
    });
  }
  if (params.plan.unresolvedDiscrepancyCount > 0) {
    return deepFreeze({
      ok: false,
      code: ReceivingGovernanceErrorCode.UnresolvedDiscrepanciesBlock,
      reason: `Cannot build P3.3 handover intent with ${params.plan.unresolvedDiscrepancyCount} unresolved discrepancy(ies).`,
    });
  }

  const lines: P33ReceivingLedgerHandoverLine[] = [];
  let totalAccepted = 0n;
  for (const line of params.plan.lines) {
    const qty = BigInt(line.acceptedProposedQtyScaled);
    if (qty > 0n) {
      totalAccepted += qty;
      lines.push({
        expectedLineId: line.expectedLineId,
        productId: line.productId,
        baseUnitId: line.baseUnitId,
        batchId: line.batchId,
        receivingLocationId: line.receivingLocationId,
        acceptedQtyScaled: qty.toString(),
      });
    }
  }
  if (totalAccepted === 0n) {
    return deepFreeze({
      ok: false,
      code: ReceivingGovernanceErrorCode.QuantityConservationViolated,
      reason: 'Handover intent requires at least one accepted line quantity > 0.',
    });
  }

  return deepFreeze({
    ok: true,
    intent: {
      contractVersion: WAREHOUSE_RECEIVING_CONTRACT_VERSION,
      receivingSessionId: params.plan.receivingSessionId,
      expectedDeliveryRefId: params.expectedDeliveryRefId,
      purchaseOrderId: params.purchaseOrderId,
      tenantId: params.tenantId,
      supplierId: params.supplierId,
      warehouseId: params.warehouseId,
      idempotencyKey: params.plan.idempotencyKey,
      requestHashSha256: params.plan.requestHashSha256,
      lines,
      totalAcceptedScaled: totalAccepted.toString(),
      targetAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
      gateFlag: 'WAREHOUSE_POSTING_DISABLED',
      postingEnabled: false,
      invokesStockLedgerService: false,
      isAvailableInventory: false,
      requiresSharedAcidUnitOfWork: true,
      requiresDurableIdempotency: true,
      requiresPersistedAuditSink: true,
      openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
    },
  });
}

/**
 * Checks P7.05 durable idempotency gate for receiving submissions. Default
 * adapter fails closed (`WH_RCV_PERSISTENCE_UNAVAILABLE`) — never fakes durability.
 */
export async function checkReceivingSubmissionIdempotency(
  plan: ReceivingSessionPlanResult,
  tenantId: ReceivingSessionPlanRequest['expectedDelivery']['tenantId'],
  port: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
) {
  if (!plan.ok || !plan.requestHashSha256) {
    return deepFreeze({
      allowed: false,
      code: ReceivingGovernanceErrorCode.MalformedInput,
      reason: 'Invalid receiving plan.',
      reconciliationRequired: false,
      durableIdempotency: port.durable,
    });
  }
  const decision = await evaluateIdempotencyDecision(port, {
    tenantId,
    operationType: 'warehouse.receiving.submit',
    idempotencyKey: plan.idempotencyKey,
    requestHashSha256: plan.requestHashSha256,
  });
  return deepFreeze({
    allowed: decision.allowExecution,
    code:
      decision.code === WarehouseReliabilityErrorCode.PersistenceUnavailable
        ? ReceivingGovernanceErrorCode.PersistenceUnavailable
        : decision.allowExecution
          ? null
          : ReceivingGovernanceErrorCode.IdempotencyBlocked,
    reason: decision.reason,
    reconciliationRequired: decision.reconciliationRequired,
    durableIdempotency: port.durable,
  });
}

export function inspectReceivingReadiness() {
  return deepFreeze({
    contractVersion: WAREHOUSE_RECEIVING_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_RECEIVING_NON_CLAIMS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
