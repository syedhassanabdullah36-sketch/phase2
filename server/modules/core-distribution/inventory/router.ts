/**
 * Deterministic Inventory Core HTTP API router (P3.3.5).
 *
 * Mounted at `/api/inventory` (consistent with `/api/catalogue`).
 *
 * Mutations (require verified AuthPrincipal, matching x-tenant-id if sent,
 * RBAC + non-AI governance guard, and Idempotency-Key header):
 * - POST /receipts
 * - POST /issues
 * - POST /adjustments
 * - POST /opening-stock
 * - POST /transactions/:id/reverse
 * - POST /availability-transfers   -> explicitly 501 NOT_IMPLEMENTED (unsupported by P3.3.3 ledger)
 * - POST /batches/:batchId/quarantine -> explicitly 501 NOT_IMPLEMENTED (blocked pending policy & ledger)
 * - POST /batches/:batchId/release    -> explicitly 501 NOT_IMPLEMENTED (blocked pending policy & ledger)
 *
 * Read-only queries (require verified AuthPrincipal + INVENTORY_PERMISSIONS.READ):
 * - GET  /transactions
 * - GET  /transactions/:id
 * - GET  /movements
 * - GET  /movements/:id
 * - GET  /balances/:productId
 * - GET  /availability/:productId
 * - GET  /reconciliation/:productId
 * - GET  /batches
 * - GET  /batches/:batchId
 * - GET  /batches/:batchId/balance
 * - GET  /batches/:batchId/movements
 * - GET  /batches/:batchId/reconciliation
 * - GET  /transactions/:id/batch-legs
 * - GET  /movements/:id/batch-legs
 * - GET  /products/:productId/batch-balances
 * - GET  /products/:productId/batch-reconciliation
 * - POST /fefo/plan                  (pure read-only planning; zero mutation/reservation)
 * - POST /expiry/evaluate            (pure read-only single-batch expiry evaluation)
 * - POST /expiry/intelligence        (pure read-only product expiry intelligence report)
 *
 * SECURITY & BOUNDARY GUARANTEES:
 * - Fails closed with 401 UNAUTHORIZED unless a verified AuthPrincipal resolver is wired.
 * - Rejects `?tenantId=` query params (400), body `tenantId` (403), and mismatched
 *   raw `x-tenant-id` headers including malformed/colon tokens (403).
 * - Does NOT expose projection repair (`repairProductBalance`, `repairBatchBalance`)
 *   or rebuild mutations as public API routes.
 * - Does NOT duplicate ledger or projection arithmetic in route handlers.
 * - Underlying in-memory adapters remain explicitly NON-PRODUCTION. After a committed
 *   ledger mutation, projection catch-up runs best-effort and reports explicit
 *   `projectionSync` (and `batchProjectionSync` when batch legs were committed) status
 *   (`synced` | `failed` | `not_configured`) — never pretending independent in-memory
 *   stores share a distributed ACID transaction.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { ApiErrorCode } from '../../../../src/shared/api.ts';
import {
  ExpiryBoundaryPolicy,
  type BatchId,
  type BatchProjectionCompleteness,
  type UnprojectedCommittedBatchRef,
} from '../../../../src/shared/batchInventory.ts';
import { validateIdentifier, type ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import { HTTP_HEADERS } from '../../../../src/shared/constants.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionType,
  StockBucket,
  StockMovementDirection,
  type InventoryTransactionId,
  type StockMovementId,
} from '../../../../src/shared/inventory.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  requireIdempotencyKey,
  sendError,
  sendSuccess,
} from '../../../middleware/requestContext.ts';
import type { PrincipalResolver } from '../catalogue/router.ts';
import type { BatchBalanceProjectionService } from './batchProjectionService.ts';
import type { ProductBatchRepository } from './batchRepository.ts';
import {
  assessQuarantineReleaseSafety,
  buildExpiryIntelligenceReport,
  evaluateBatchExpiry,
  type ExpiryEvaluationPolicy,
} from './expiryIntelligence.ts';
import {
  planFefoAllocation,
  type FefoAllocationPolicy,
  type FefoBatchCandidate,
} from './fefoAllocation.ts';
import type { StockBalanceProjectionService } from './projectionService.ts';
import type {
  BatchLegAllocationInput,
  LedgerAdjustmentLineInput,
  LedgerMovementLineInput,
  LedgerPostingResult,
  StockLedgerService,
} from './service.ts';

export interface InventoryRouterOptions {
  readonly ledgerService: StockLedgerService;
  readonly projectionService?: StockBalanceProjectionService;
  readonly batchRepository?: ProductBatchRepository;
  readonly batchProjectionService?: BatchBalanceProjectionService;
  /**
   * Authoritative principal resolver backed by verified auth middleware.
   * Defaults to fail-closed (returns null -> 401 UNAUTHORIZED).
   */
  readonly resolvePrincipal?: PrincipalResolver;
}

interface AuthorizedInventoryContext {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
}

interface ProjectionSyncOutcome {
  readonly status: 'synced' | 'failed' | 'not_configured';
  readonly syncedProductIds: readonly string[];
  readonly error: string | null;
}

interface BatchProjectionSyncOutcome {
  readonly status: 'synced' | 'failed' | 'not_configured';
  readonly syncedBatches: readonly { readonly productId: string; readonly batchId: string }[];
  readonly error: string | null;
}

interface MutationApiResponse extends LedgerPostingResult {
  readonly projectionSync: ProjectionSyncOutcome;
  readonly batchProjectionSync?: BatchProjectionSyncOutcome;
}

const STRICT_UINT_PATTERN = /^\d+$/;
const VALID_TX_TYPES = new Set<string>(Object.values(InventoryTransactionType));
const VALID_BUCKETS = new Set<string>(Object.values(StockBucket));
const VALID_DIRECTIONS = new Set<string>(Object.values(StockMovementDirection));
const VALID_REF_TYPES = new Set<string>(Object.values(InventoryReferenceType));

function assertPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InventoryError(InventoryErrorCode.ValidationError, `${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function assertAllowedBodyKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (key === 'tenantId') {
      throw new InventoryError(
        InventoryErrorCode.TenantMismatch,
        'Client-supplied "tenantId" in request body is forbidden; tenant identity is derived exclusively from verified authentication context.',
      );
    }
    if (!allowSet.has(key)) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        `Unsupported field "${key}" in ${label}.`,
      );
    }
  }
}

function assertAllowedQueryParams(req: Request, allowed: readonly string[]): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(req.query)) {
    if (key === 'tenantId') {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Query parameter "tenantId" is not permitted; tenant scope is derived exclusively from verified authentication context.',
      );
    }
    if (!allowSet.has(key)) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        `Unsupported query parameter "${key}".`,
      );
    }
  }
}

function readSingleQueryParam(req: Request, name: string): string | undefined {
  const raw = req.query[name];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `Query parameter "${name}" must be a single string value.`,
    );
  }
  return raw;
}

function parsePagination(req: Request): { limit?: number; offset?: number } {
  const result: { limit?: number; offset?: number } = {};
  const limitRaw = readSingleQueryParam(req, 'limit');
  if (limitRaw !== undefined) {
    if (!STRICT_UINT_PATTERN.test(limitRaw)) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Query parameter "limit" must be an integer between 1 and 200.',
      );
    }
    const n = Number.parseInt(limitRaw, 10);
    if (n < 1 || n > 200) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Query parameter "limit" must be between 1 and 200.',
      );
    }
    result.limit = n;
  }
  const offsetRaw = readSingleQueryParam(req, 'offset');
  if (offsetRaw !== undefined) {
    if (!STRICT_UINT_PATTERN.test(offsetRaw)) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Query parameter "offset" must be a non-negative integer.',
      );
    }
    result.offset = Number.parseInt(offsetRaw, 10);
  }
  return result;
}

function requireStringField(obj: Record<string, unknown>, field: string, label: string): string {
  const val = obj[field];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `${label}.${field} must be a non-empty string.`,
    );
  }
  return val;
}

function optionalNullableString(
  obj: Record<string, unknown>,
  field: string,
  label: string,
): string | null | undefined {
  const val = obj[field];
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val !== 'string') {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `${label}.${field} must be a string or null.`,
    );
  }
  return val;
}

function parseOptionalRefType(
  obj: Record<string, unknown>,
  label: string,
): InventoryReferenceType | undefined {
  const raw = obj.referenceType;
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !VALID_REF_TYPES.has(raw)) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `${label}.referenceType is invalid.`,
    );
  }
  return raw as InventoryReferenceType;
}

function parseOptionalBatchAllocations(
  obj: Record<string, unknown>,
  label: string,
): readonly BatchLegAllocationInput[] | undefined {
  const raw = obj.batchAllocations;
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `${label}.batchAllocations must be a non-empty array.`,
    );
  }
  if (raw.length > 100) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `${label}.batchAllocations cannot exceed 100 allocations per line.`,
    );
  }
  return raw.map((entry, idx) => {
    const entryLabel = `${label}.batchAllocations[${idx}]`;
    const allocObj = assertPlainObject(entry, entryLabel);
    assertAllowedBodyKeys(allocObj, ['batchId', 'quantity'], entryLabel);
    return {
      batchId: requireStringField(allocObj, 'batchId', entryLabel) as BatchId,
      quantity: requireStringField(allocObj, 'quantity', entryLabel),
    };
  });
}

function parseMovementLine(rawLine: unknown, index: number): LedgerMovementLineInput {
  const label = `lines[${index}]`;
  const obj = assertPlainObject(rawLine, label);
  assertAllowedBodyKeys(
    obj,
    ['productId', 'baseUnitId', 'quantity', 'bucket', 'packagingTrace', 'batchAllocations'],
    label,
  );

  const productId = requireStringField(obj, 'productId', label) as ProductId;
  const baseUnitId = requireStringField(obj, 'baseUnitId', label);
  const quantity = requireStringField(obj, 'quantity', label);

  let bucket: StockBucket | undefined;
  if (obj.bucket !== undefined) {
    if (typeof obj.bucket !== 'string' || !VALID_BUCKETS.has(obj.bucket)) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        `${label}.bucket must be "available" or "unavailable".`,
      );
    }
    bucket = obj.bucket as StockBucket;
  }

  let packagingTrace: LedgerMovementLineInput['packagingTrace'];
  if (obj.packagingTrace !== undefined && obj.packagingTrace !== null) {
    packagingTrace = assertPlainObject(
      obj.packagingTrace,
      `${label}.packagingTrace`,
    ) as unknown as NonNullable<LedgerMovementLineInput['packagingTrace']>;
  } else if (obj.packagingTrace === null) {
    packagingTrace = null;
  }

  const batchAllocations = parseOptionalBatchAllocations(obj, label);

  return {
    productId,
    baseUnitId,
    quantity,
    ...(bucket ? { bucket } : {}),
    packagingTrace,
    ...(batchAllocations !== undefined ? { batchAllocations } : {}),
  };
}

function parseAdjustmentLine(rawLine: unknown, index: number): LedgerAdjustmentLineInput {
  const label = `lines[${index}]`;
  const obj = assertPlainObject(rawLine, label);
  assertAllowedBodyKeys(
    obj,
    ['productId', 'baseUnitId', 'quantity', 'direction', 'bucket', 'packagingTrace', 'batchAllocations'],
    label,
  );

  const dir = obj.direction;
  if (typeof dir !== 'string' || !VALID_DIRECTIONS.has(dir)) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `${label}.direction must be "in" or "out".`,
    );
  }
  const { direction: _dir, ...rest } = obj;
  void _dir;
  const base = parseMovementLine(rest, index);
  return { ...base, direction: dir as StockMovementDirection };
}

function parseOptionalBusinessTime(
  raw: unknown,
): { readonly instantIso: string; readonly timezone: string } | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, 'businessTime');
  assertAllowedBodyKeys(obj, ['instantIso', 'timezone'], 'businessTime');
  return {
    instantIso: requireStringField(obj, 'instantIso', 'businessTime'),
    timezone: requireStringField(obj, 'timezone', 'businessTime'),
  };
}

function parseFefoPolicy(raw: unknown): FefoAllocationPolicy {
  const obj = assertPlainObject(raw, 'policy');
  assertAllowedBodyKeys(obj, ['expiryBoundaryPolicy', 'expiryTrackingRequired'], 'policy');
  const boundary = obj.expiryBoundaryPolicy;
  if (
    boundary !== ExpiryBoundaryPolicy.OnOrAfter &&
    boundary !== ExpiryBoundaryPolicy.After
  ) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `policy.expiryBoundaryPolicy must be "${ExpiryBoundaryPolicy.OnOrAfter}" or "${ExpiryBoundaryPolicy.After}".`,
    );
  }
  if (typeof obj.expiryTrackingRequired !== 'boolean') {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'policy.expiryTrackingRequired must be an explicit boolean.',
    );
  }
  return {
    expiryBoundaryPolicy: boundary,
    expiryTrackingRequired: obj.expiryTrackingRequired,
  };
}

function parseExpiryPolicy(raw: unknown): ExpiryEvaluationPolicy {
  const obj = assertPlainObject(raw, 'policy');
  assertAllowedBodyKeys(
    obj,
    ['policyVersion', 'expiryBoundaryPolicy', 'expiryTrackingRequired', 'nearExpiryThresholdDays'],
    'policy',
  );
  const policyVersion = requireStringField(obj, 'policyVersion', 'policy');
  const boundary = obj.expiryBoundaryPolicy;
  if (
    boundary !== ExpiryBoundaryPolicy.OnOrAfter &&
    boundary !== ExpiryBoundaryPolicy.After
  ) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `policy.expiryBoundaryPolicy must be "${ExpiryBoundaryPolicy.OnOrAfter}" or "${ExpiryBoundaryPolicy.After}".`,
    );
  }
  if (typeof obj.expiryTrackingRequired !== 'boolean') {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'policy.expiryTrackingRequired must be an explicit boolean.',
    );
  }
  const threshold = obj.nearExpiryThresholdDays;
  if (threshold !== null && (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 0)) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'policy.nearExpiryThresholdDays must be a non-negative integer or null.',
    );
  }
  return {
    policyVersion,
    expiryBoundaryPolicy: boundary,
    expiryTrackingRequired: obj.expiryTrackingRequired,
    nearExpiryThresholdDays: threshold as number | null,
  };
}

function parseLinesArray<T>(rawBody: Record<string, unknown>, parser: (v: unknown, i: number) => T): T[] {
  const rawLines = rawBody.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'Request body "lines" must be a non-empty array.',
    );
  }
  if (rawLines.length > 100) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'Request body "lines" cannot exceed 100 lines per transaction.',
    );
  }
  return rawLines.map((line, i) => parser(line, i));
}

function mapInventoryErrorToHttp(err: InventoryError): { status: number; code: ApiErrorCode } {
  switch (err.code) {
    case InventoryErrorCode.ValidationError:
    case InventoryErrorCode.InvalidMovementSemantics:
    case InventoryErrorCode.InvalidTransactionState:
    case InventoryErrorCode.BaseUnitUnresolved:
    case InventoryErrorCode.QuantityOverflow:
      return { status: 400, code: ApiErrorCode.BadRequest };
    case InventoryErrorCode.TenantMismatch:
    case InventoryErrorCode.LifecycleBlocked:
      return { status: 403, code: ApiErrorCode.Forbidden };
    case InventoryErrorCode.NotFound:
      return { status: 404, code: ApiErrorCode.NotFound };
    case InventoryErrorCode.OpeningStockAlreadyPosted:
    case InventoryErrorCode.AlreadyReversed:
    case InventoryErrorCode.ReversalNotAllowed:
    case InventoryErrorCode.VersionConflict:
    case InventoryErrorCode.IdempotencyConflict:
    case InventoryErrorCode.InsufficientStock:
    case InventoryErrorCode.NegativeStockForbidden:
    case InventoryErrorCode.ReversalQuantityExceeded:
    case InventoryErrorCode.PartialReversalNotAllowed:
    case InventoryErrorCode.BaseUnitMismatch:
    case InventoryErrorCode.ProductNotEligible:
      return { status: 409, code: ApiErrorCode.Conflict };
    case InventoryErrorCode.InvariantViolation:
    default:
      return { status: 500, code: ApiErrorCode.InternalError };
  }
}

function handleInventoryError(
  req: Request,
  res: Response,
  err: unknown,
  next: NextFunction,
): void {
  if (err instanceof InventoryError) {
    const mapped = mapInventoryErrorToHttp(err);
    const safeMessage =
      mapped.status >= 500 ? 'An internal inventory integrity error occurred.' : err.message;
    sendError(req, res, mapped.status, mapped.code, safeMessage, {
      inventoryCode: err.code,
      ...(err.details ?? {}),
    });
    return;
  }
  next(err);
}

export function createInventoryRouter(options: InventoryRouterOptions): Router {
  const router = Router();
  const { ledgerService, projectionService, batchRepository, batchProjectionService } = options;
  const resolvePrincipal: PrincipalResolver = options.resolvePrincipal ?? (() => null);

  async function resolveAuthorizedContext(
    req: Request,
    res: Response,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ): Promise<AuthorizedInventoryContext | null> {
    const principal = await resolvePrincipal(req);
    if (!principal) {
      sendError(
        req,
        res,
        401,
        ApiErrorCode.Unauthorized,
        'Verified authentication principal is required; production auth middleware is not yet configured.',
      );
      return null;
    }

    let principalActorId: string;
    let principalTenantId: string;
    try {
      principalActorId = validateIdentifier(principal.actorId, 'principal.actorId');
      principalTenantId = validateIdentifier(principal.tenantId, 'principal.tenantId');
    } catch {
      sendError(
        req,
        res,
        401,
        ApiErrorCode.Unauthorized,
        'Authentication principal context is malformed.',
      );
      return null;
    }

    // Fail closed on ANY raw x-tenant-id header mismatch (including malformed/colon tokens).
    const rawHeaderTenant = req.header(HTTP_HEADERS.TENANT_ID);
    if (rawHeaderTenant !== undefined && rawHeaderTenant.trim() !== principalTenantId) {
      sendError(
        req,
        res,
        403,
        ApiErrorCode.Forbidden,
        'Header tenant ID does not match authenticated principal tenant.',
        { inventoryCode: InventoryErrorCode.TenantMismatch },
      );
      return null;
    }

    const decision = evaluateGovernanceGuard({
      principal: {
        ...principal,
        actorId: principalActorId,
        tenantId: principalTenantId,
      },
      targetTenantId: principalTenantId,
      requiredPermission,
      isStateMutating,
    });
    if (!decision.allowed) {
      sendError(req, res, 403, ApiErrorCode.Forbidden, decision.reason, {
        inventoryCode: InventoryErrorCode.LifecycleBlocked,
      });
      return null;
    }

    const correlationId =
      req.distrovaContext?.correlationId ?? req.distrovaContext?.requestId ?? 'unknown';
    const requestId = req.distrovaContext?.requestId ?? correlationId;

    req.distrovaContext = {
      ...req.distrovaContext,
      requestId,
      correlationId,
      tenant: {
        tenantId: principalTenantId,
        isolationMode: 'strict_row_scoped',
        source: 'auth_token',
      },
    };

    return {
      principal: {
        ...principal,
        actorId: principalActorId,
        tenantId: principalTenantId,
      },
      targetTenantId: principalTenantId,
      correlationId,
      ...(isStateMutating && req.distrovaContext.idempotencyKey
        ? { idempotencyKey: req.distrovaContext.idempotencyKey }
        : {}),
    };
  }

  /**
   * Best-effort post-commit projection catch-up for affected products.
   * Explicitly surfaces sync status without claiming cross-store ACID atomicity.
   */
  async function syncProjectionAfterCommit(
    ctx: AuthorizedInventoryContext,
    posting: LedgerPostingResult,
  ): Promise<ProjectionSyncOutcome> {
    if (!projectionService) {
      return { status: 'not_configured', syncedProductIds: [], error: null };
    }
    const productIds = [...new Set(posting.movements.map((m) => m.productId))];
    const synced: string[] = [];
    try {
      for (const productId of productIds) {
        await projectionService.catchUpProductFromLedger(
          { principal: ctx.principal, targetTenantId: ctx.targetTenantId },
          productId,
        );
        synced.push(productId);
      }
      return { status: 'synced', syncedProductIds: synced, error: null };
    } catch (err) {
      return {
        status: 'failed',
        syncedProductIds: synced,
        error: err instanceof Error ? err.message : 'Projection catch-up failed.',
      };
    }
  }

  /**
   * Best-effort post-commit batch projection catch-up for affected batches.
   * Explicitly surfaces sync status without claiming cross-store ACID atomicity.
   */
  async function syncBatchProjectionAfterCommit(
    ctx: AuthorizedInventoryContext,
    posting: LedgerPostingResult,
  ): Promise<BatchProjectionSyncOutcome | undefined> {
    const batchLegs = posting.batchLegs;
    if (!batchLegs || batchLegs.length === 0) {
      return undefined;
    }
    if (!batchProjectionService) {
      return { status: 'not_configured', syncedBatches: [], error: null };
    }
    const seen = new Set<string>();
    const pairs: Array<{ readonly productId: ProductId; readonly batchId: BatchId }> = [];
    for (const leg of batchLegs) {
      const key = `${leg.productId}\0${leg.batchId}`;
      if (!seen.has(key)) {
        seen.add(key);
        pairs.push({ productId: leg.productId, batchId: leg.batchId });
      }
    }
    const syncedBatches: Array<{ readonly productId: string; readonly batchId: string }> = [];
    try {
      for (const pair of pairs) {
        await batchProjectionService.catchUpBatchFromLedger(
          { principal: ctx.principal, targetTenantId: ctx.targetTenantId },
          pair.productId,
          pair.batchId,
        );
        syncedBatches.push({ productId: pair.productId, batchId: pair.batchId });
      }
      return { status: 'synced', syncedBatches, error: null };
    } catch (err) {
      return {
        status: 'failed',
        syncedBatches,
        error: err instanceof Error ? err.message : 'Batch projection catch-up failed.',
      };
    }
  }

  /**
   * Derive authoritative receipt sequence tie-breaker strictly from committed
   * non-reversal inflow batch legs on the server. Never trust client-supplied values.
   */
  async function deriveVerifiedReceiptSequence(
    ctx: AuthorizedInventoryContext,
    batchId: BatchId,
  ): Promise<string | null> {
    const legs = await ledgerService.getBatchLegsByBatchId(ctx, batchId);
    let minSeq: bigint | null = null;
    for (const leg of legs) {
      if (leg.direction !== StockMovementDirection.In) continue;
      if (leg.reversesMovementId !== null) continue;
      const mv = await ledgerService.getPostedMovement(ctx, leg.movementId);
      if (!mv || mv.sequence === null || !STRICT_UINT_PATTERN.test(mv.sequence)) continue;
      const seq = BigInt(mv.sequence);
      if (seq <= 0n) continue;
      if (minSeq === null || seq < minSeq) {
        minSeq = seq;
      }
    }
    return minSeq !== null ? minSeq.toString() : null;
  }

  /**
   * Read authoritative P3.3 committed batch-leg coverage for a single
   * `(tenantId, productId, batchId)` including reversals.
   * Used by both M01 (per-batch freshness) and M02 (missing-projection
   * completeness) without duplicating sequence tracking or reconstructing balances.
   */
  async function summarizeCommittedBatchLegs(
    ctx: AuthorizedInventoryContext,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<{ readonly legCount: number; readonly latestCommittedSequence: string | null }> {
    const legs = await ledgerService.getBatchLegsByBatchId(ctx, batchId);
    let legCount = 0;
    let maxSeq: bigint | null = null;
    for (const leg of legs) {
      if (leg.tenantId !== ctx.targetTenantId || leg.productId !== productId) continue;
      legCount += 1;
      const mv = await ledgerService.getPostedMovement(ctx, leg.movementId);
      if (!mv || mv.sequence === null || !STRICT_UINT_PATTERN.test(mv.sequence)) continue;
      const seq = BigInt(mv.sequence);
      if (seq <= 0n) continue;
      if (maxSeq === null || seq > maxSeq) {
        maxSeq = seq;
      }
    }
    return {
      legCount,
      latestCommittedSequence: maxSeq !== null ? maxSeq.toString() : null,
    };
  }

  /**
   * Collect any batchIds appearing in committed product ledger legs that are
   * absent from `batchRepository.listBatchesByProduct` (defensive orphan check).
   * Paginates past 200 movements to match authoritative ledger history.
   */
  async function findOrphanedLedgerBatchIds(
    ctx: AuthorizedInventoryContext,
    productId: ProductId,
    registeredBatchIds: ReadonlySet<BatchId>,
  ): Promise<readonly BatchId[]> {
    const orphaned = new Set<BatchId>();
    const pageSize = 200;
    let offset = 0;
    while (true) {
      const page = await ledgerService.listPostedMovements(ctx, {
        productId,
        limit: pageSize,
        offset,
      });
      for (const mv of page.items) {
        const mvLegs = await ledgerService.getBatchLegsByMovementId(ctx, mv.id);
        for (const leg of mvLegs) {
          if (
            leg.tenantId === ctx.targetTenantId &&
            leg.productId === productId &&
            !registeredBatchIds.has(leg.batchId)
          ) {
            orphaned.add(leg.batchId);
          }
        }
      }
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) break;
    }
    return [...orphaned].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * Shared read-only batch dataset & projection-completeness loader used by both
   * `POST /fefo/plan` and `POST /expiry/intelligence` (M01 & M02).
   *
   * Distinguishes legitimately unmoved registered batches (0 committed legs)
   * from committed batches missing a projection (`MISSING_BATCH_PROJECTION`).
   *
   * NON-PRODUCTION READ BOUNDARY: in-memory repositories do not share an MVCC
   * REPEATABLE READ snapshot across ledger, batch identity, and projection stores.
   */
  async function loadProjectedBatchDataset(
    ctx: AuthorizedInventoryContext,
    productId: ProductId,
  ): Promise<{
    readonly projectedEntries: readonly {
      readonly batch: Awaited<ReturnType<NonNullable<typeof batchRepository>['listBatchesByProduct']>>[number];
      readonly balance: NonNullable<Awaited<ReturnType<NonNullable<typeof batchProjectionService>['getBatchBalance']>>>;
    }[];
    readonly projectionCompleteness: BatchProjectionCompleteness;
  }> {
    const batches = await batchRepository!.listBatchesByProduct(ctx.targetTenantId, productId);
    const registeredIds = new Set<BatchId>(batches.map((b) => b.identity.id));
    const projectedEntries: Array<{
      readonly batch: (typeof batches)[number];
      readonly balance: NonNullable<
        Awaited<ReturnType<NonNullable<typeof batchProjectionService>['getBatchBalance']>>
      >;
    }> = [];
    const unprojectedCommittedBatches: UnprojectedCommittedBatchRef[] = [];

    for (const batch of batches) {
      const balance = await batchProjectionService!.getBatchBalance(
        ctx,
        productId,
        batch.identity.id,
      );
      if (!balance) {
        const legSummary = await summarizeCommittedBatchLegs(ctx, productId, batch.identity.id);
        if (legSummary.legCount > 0) {
          unprojectedCommittedBatches.push(
            Object.freeze({
              batchId: batch.identity.id,
              batchNumber: batch.identity.batchNumber,
              committedLegCount: legSummary.legCount,
              latestCommittedSequence: legSummary.latestCommittedSequence,
            }),
          );
        }
        continue;
      }
      projectedEntries.push({ batch, balance });
    }

    unprojectedCommittedBatches.sort((a, b) =>
      a.batchId < b.batchId ? -1 : a.batchId > b.batchId ? 1 : 0,
    );
    const orphanedLedgerBatchIds = await findOrphanedLedgerBatchIds(
      ctx,
      productId,
      registeredIds,
    );
    const missingProjectionCount = unprojectedCommittedBatches.length;
    const isComplete = missingProjectionCount === 0 && orphanedLedgerBatchIds.length === 0;

    return {
      projectedEntries,
      projectionCompleteness: Object.freeze({
        status: isComplete ? 'complete' : 'incomplete_missing_projection',
        isComplete,
        unprojectedCommittedBatches: Object.freeze(unprojectedCommittedBatches),
        missingProjectionCount,
        orphanedLedgerBatchIds: Object.freeze([...orphanedLedgerBatchIds]),
      }),
    };
  }

  /**
   * Distinguish nonexistent batch identity, legitimately unmoved batch (0 legs),
   * and committed batch missing its projection (`MISSING_BATCH_PROJECTION`).
   */
  async function throwMissingBatchProjectionOrNotFound(
    ctx: AuthorizedInventoryContext,
    productId: ProductId,
    batchId: BatchId,
    knownBatchExists: boolean,
  ): Promise<never> {
    if (!knownBatchExists && batchRepository) {
      const batch = await batchRepository.getBatchById(ctx.targetTenantId, batchId);
      if (!batch || batch.identity.productId !== productId) {
        throw new InventoryError(InventoryErrorCode.NotFound, 'Batch record not found.');
      }
    }
    const legSummary = await summarizeCommittedBatchLegs(ctx, productId, batchId);
    if (legSummary.legCount > 0) {
      throw new InventoryError(
        InventoryErrorCode.NotFound,
        `Committed ledger movements exist for batch "${batchId}", but no batch balance projection exists yet (MISSING_BATCH_PROJECTION).`,
        {
          reason: 'MISSING_BATCH_PROJECTION',
          committedLegCount: legSummary.legCount,
          latestCommittedSequence: legSummary.latestCommittedSequence,
        },
      );
    }
    throw new InventoryError(
      InventoryErrorCode.NotFound,
      'Batch exists with zero committed ledger movements; no batch balance projection exists.',
      { reason: 'NO_COMMITTED_MOVEMENTS' },
    );
  }

  function runRead<TData>(
    handler: (ctx: AuthorizedInventoryContext, req: Request) => Promise<TData>,
  ) {
    return (req: Request, res: Response, next: NextFunction): void => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
          if (!ctx) return;
          const data = await handler(ctx, req);
          sendSuccess(req, res, data, 200);
        } catch (err) {
          handleInventoryError(req, res, err, next);
        }
      })();
    };
  }

  function runMutation(
    requiredPermission: PermissionCode,
    handler: (ctx: AuthorizedInventoryContext, req: Request) => Promise<LedgerPostingResult>,
  ) {
    return (req: Request, res: Response, next: NextFunction): void => {
      void (async () => {
        try {
          // 1. Auth + tenant + RBAC/AI governance BEFORE idempotency-key check.
          const ctx = await resolveAuthorizedContext(req, res, requiredPermission, true);
          if (!ctx) return;

          // 2. Require fail-closed Idempotency-Key header.
          let keyOk = false;
          requireIdempotencyKey(req, res, () => {
            keyOk = true;
          });
          if (!keyOk) return;

          const activeCtx: AuthorizedInventoryContext = {
            ...ctx,
            idempotencyKey: req.distrovaContext!.idempotencyKey,
          };

          // 3. Execute authoritative ledger mutation.
          const posting = await handler(activeCtx, req);

          // 4. Advance derived projections transparently (non-atomic across in-memory stores).
          const projectionSync = await syncProjectionAfterCommit(activeCtx, posting);
          const batchProjectionSync = await syncBatchProjectionAfterCommit(activeCtx, posting);
          const responsePayload: MutationApiResponse = {
            ...posting,
            projectionSync,
            ...(batchProjectionSync !== undefined ? { batchProjectionSync } : {}),
          };

          sendSuccess(req, res, responsePayload, posting.replayed ? 200 : 201);
        } catch (err) {
          handleInventoryError(req, res, err, next);
        }
      })();
    };
  }

  // =========================================================================
  // 1. Supported Ledger Mutations
  // =========================================================================

  router.post(
    '/receipts',
    runMutation(INVENTORY_PERMISSIONS.WRITE, async (ctx, req) => {
      const body = assertPlainObject(req.body, 'body');
      assertAllowedBodyKeys(body, ['referenceType', 'referenceId', 'reason', 'lines'], 'body');
      const lines = parseLinesArray(body, parseMovementLine);
      return ledgerService.postReceipt(ctx, {
        referenceType: parseOptionalRefType(body, 'body'),
        referenceId: optionalNullableString(body, 'referenceId', 'body'),
        reason: optionalNullableString(body, 'reason', 'body'),
        lines,
      });
    }),
  );

  router.post(
    '/issues',
    runMutation(INVENTORY_PERMISSIONS.WRITE, async (ctx, req) => {
      const body = assertPlainObject(req.body, 'body');
      assertAllowedBodyKeys(body, ['referenceType', 'referenceId', 'reason', 'lines'], 'body');
      const lines = parseLinesArray(body, parseMovementLine);
      return ledgerService.postIssue(ctx, {
        referenceType: parseOptionalRefType(body, 'body'),
        referenceId: optionalNullableString(body, 'referenceId', 'body'),
        reason: optionalNullableString(body, 'reason', 'body'),
        lines,
      });
    }),
  );

  router.post(
    '/adjustments',
    runMutation(INVENTORY_PERMISSIONS.ADJUST, async (ctx, req) => {
      const body = assertPlainObject(req.body, 'body');
      assertAllowedBodyKeys(body, ['referenceType', 'referenceId', 'reason', 'lines'], 'body');
      const reason = requireStringField(body, 'reason', 'body');
      const lines = parseLinesArray(body, parseAdjustmentLine);
      return ledgerService.postAdjustment(ctx, {
        referenceType: parseOptionalRefType(body, 'body'),
        referenceId: optionalNullableString(body, 'referenceId', 'body'),
        reason,
        lines,
      });
    }),
  );

  router.post(
    '/opening-stock',
    runMutation(INVENTORY_PERMISSIONS.OPENING, async (ctx, req) => {
      const body = assertPlainObject(req.body, 'body');
      assertAllowedBodyKeys(body, ['referenceId', 'reason', 'lines'], 'body');
      const reason = requireStringField(body, 'reason', 'body');
      const lines = parseLinesArray(body, parseMovementLine);
      return ledgerService.postOpeningStock(ctx, {
        referenceId: optionalNullableString(body, 'referenceId', 'body'),
        reason,
        lines,
      });
    }),
  );

  router.post(
    '/transactions/:id/reverse',
    runMutation(INVENTORY_PERMISSIONS.REVERSE, async (ctx, req) => {
      const body = assertPlainObject(req.body, 'body');
      assertAllowedBodyKeys(body, ['reason', 'referenceId'], 'body');
      const reason = requireStringField(body, 'reason', 'body');
      const originalTransactionId = req.params.id as InventoryTransactionId;
      return ledgerService.postReversal(ctx, {
        originalTransactionId,
        reason,
        referenceId: optionalNullableString(body, 'referenceId', 'body'),
      });
    }),
  );

  // Explicitly unsupported operation: AvailabilityTransfer remains blocked in P3.3.3 ledger.
  router.post('/availability-transfers', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.ADJUST, true);
        if (!ctx) return;
        sendError(
          req,
          res,
          501,
          ApiErrorCode.NotImplemented,
          'Availability transfer posting is not supported by the P3.3.3 stock ledger.',
          { inventoryCode: InventoryErrorCode.InvalidMovementSemantics },
        );
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  // =========================================================================
  // 2. Read-Only Ledger History Queries
  // =========================================================================

  router.get(
    '/transactions',
    runRead(async (ctx, req) => {
      assertAllowedQueryParams(req, ['transactionType', 'limit', 'offset']);
      const pagination = parsePagination(req);
      const txTypeRaw = readSingleQueryParam(req, 'transactionType');
      let transactionType: InventoryTransactionType | undefined;
      if (txTypeRaw !== undefined) {
        if (!VALID_TX_TYPES.has(txTypeRaw)) {
          throw new InventoryError(
            InventoryErrorCode.ValidationError,
            `Invalid transactionType filter "${txTypeRaw}".`,
          );
        }
        transactionType = txTypeRaw as InventoryTransactionType;
      }
      return ledgerService.listPostedTransactions(ctx, { ...pagination, transactionType });
    }),
  );

  router.get(
    '/transactions/:id',
    runRead(async (ctx, req) => {
      assertAllowedQueryParams(req, []);
      const id = req.params.id as InventoryTransactionId;
      const transaction = await ledgerService.getPostedTransaction(ctx, id);
      if (!transaction) {
        throw new InventoryError(InventoryErrorCode.NotFound, 'Posted transaction not found.');
      }
      const listed = await ledgerService.listPostedMovements(ctx, {
        transactionId: transaction.id,
        limit: 200,
      });
      return { transaction, movements: listed.items };
    }),
  );

  router.get(
    '/movements',
    runRead(async (ctx, req) => {
      assertAllowedQueryParams(req, ['productId', 'transactionId', 'limit', 'offset']);
      const pagination = parsePagination(req);
      const productId = readSingleQueryParam(req, 'productId') as ProductId | undefined;
      const transactionId = readSingleQueryParam(req, 'transactionId') as
        | InventoryTransactionId
        | undefined;
      return ledgerService.listPostedMovements(ctx, {
        ...pagination,
        ...(productId ? { productId } : {}),
        ...(transactionId ? { transactionId } : {}),
      });
    }),
  );

  router.get(
    '/movements/:id',
    runRead(async (ctx, req) => {
      assertAllowedQueryParams(req, []);
      const movement = await ledgerService.getPostedMovement(ctx, req.params.id as StockMovementId);
      if (!movement) {
        throw new InventoryError(InventoryErrorCode.NotFound, 'Posted movement not found.');
      }
      return movement;
    }),
  );

  // =========================================================================
  // 3. Read-Only Balance, Availability & Reconciliation Queries
  //    (Projection repair is intentionally NOT exposed via HTTP API.)
  // =========================================================================

  router.get('/balances/:productId', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, []);
        if (!projectionService) {
          sendError(req, res, 501, ApiErrorCode.NotImplemented, 'Balance projection service is not configured.');
          return;
        }
        const balance = await projectionService.getProductBalance(
          ctx,
          req.params.productId as ProductId,
        );
        if (!balance) {
          throw new InventoryError(
            InventoryErrorCode.NotFound,
            'No stock balance projection exists for this product.',
          );
        }
        sendSuccess(req, res, balance, 200);
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  router.get('/availability/:productId', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, ['requestedQty']);
        if (!projectionService) {
          sendError(req, res, 501, ApiErrorCode.NotImplemented, 'Balance projection service is not configured.');
          return;
        }
        const requestedQty = readSingleQueryParam(req, 'requestedQty');
        const data = await projectionService.getProductAvailability(
          ctx,
          req.params.productId as ProductId,
          requestedQty,
        );
        sendSuccess(req, res, data, 200);
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  router.get('/reconciliation/:productId', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, []);
        if (!projectionService) {
          sendError(req, res, 501, ApiErrorCode.NotImplemented, 'Balance projection service is not configured.');
          return;
        }
        const data = await projectionService.reconcileProductBalance(
          ctx,
          req.params.productId as ProductId,
        );
        sendSuccess(req, res, data, 200);
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  // =========================================================================
  // 4. Blocked Batch Quarantine & Release Mutations (P3.4.6 / P3.4.7)
  //    Never implemented via AvailabilityTransfer or status-only workarounds.
  // =========================================================================

  function handleBlockedQuarantineOrRelease(req: Request, res: Response, next: NextFunction): void {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.ADJUST, true);
        if (!ctx) return;
        const safety = assessQuarantineReleaseSafety();
        sendError(
          req,
          res,
          501,
          ApiErrorCode.NotImplemented,
          'Batch quarantine and release mutations are blocked pending owner policy approval and AvailabilityTransfer activation.',
          {
            inventoryCode: InventoryErrorCode.InvalidMovementSemantics,
            safetyStatus: safety.status,
            mutationSupported: safety.mutationSupported,
            alternativeWorkaroundPermitted: safety.alternativeWorkaroundPermitted,
            blockers: safety.blockers.join(' | '),
            requiredApprovals: safety.requiredApprovals.join(' | '),
          },
        );
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  }

  router.post('/batches/:batchId/quarantine', handleBlockedQuarantineOrRelease);
  router.post('/batches/:batchId/release', handleBlockedQuarantineOrRelease);

  // =========================================================================
  // 5. Read-Only Batch Identity, Balances, Traceability & Reconciliation (P3.4.7)
  //    (Batch projection repair is intentionally NOT exposed via HTTP API.)
  // =========================================================================

  router.get('/batches', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, ['productId']);
        const productId = readSingleQueryParam(req, 'productId') as ProductId | undefined;
        if (!productId || productId.trim().length === 0) {
          throw new InventoryError(
            InventoryErrorCode.ValidationError,
            'Query parameter "productId" is required.',
          );
        }
        if (!batchRepository) {
          sendError(req, res, 501, ApiErrorCode.NotImplemented, 'Batch repository is not configured.');
          return;
        }
        const items = await batchRepository.listBatchesByProduct(ctx.targetTenantId, productId);
        sendSuccess(req, res, { productId, items, total: items.length }, 200);
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  router.get('/batches/:batchId', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, []);
        if (!batchRepository) {
          sendError(req, res, 501, ApiErrorCode.NotImplemented, 'Batch repository is not configured.');
          return;
        }
        const batch = await batchRepository.getBatchById(
          ctx.targetTenantId,
          req.params.batchId as BatchId,
        );
        if (!batch) {
          throw new InventoryError(InventoryErrorCode.NotFound, 'Batch record not found.');
        }
        sendSuccess(req, res, batch, 200);
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  router.get('/batches/:batchId/balance', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, ['productId']);
        const productId = readSingleQueryParam(req, 'productId') as ProductId | undefined;
        if (!productId || productId.trim().length === 0) {
          throw new InventoryError(
            InventoryErrorCode.ValidationError,
            'Query parameter "productId" is required.',
          );
        }
        if (!batchProjectionService) {
          sendError(
            req,
            res,
            501,
            ApiErrorCode.NotImplemented,
            'Batch balance projection service is not configured.',
          );
          return;
        }
        const balance = await batchProjectionService.getBatchBalance(
          ctx,
          productId,
          req.params.batchId as BatchId,
        );
        if (!balance) {
          await throwMissingBatchProjectionOrNotFound(
            ctx,
            productId,
            req.params.batchId as BatchId,
            false,
          );
        }
        sendSuccess(req, res, balance, 200);
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  router.get(
    '/batches/:batchId/movements',
    runRead(async (ctx, req) => {
      assertAllowedQueryParams(req, []);
      const batchId = req.params.batchId as BatchId;
      const items = await ledgerService.getBatchLegsByBatchId(ctx, batchId);
      return { batchId, items, total: items.length };
    }),
  );

  router.get(
    '/batches/:batchId/reconciliation',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
          if (!ctx) return;
          assertAllowedQueryParams(req, ['productId']);
          const productId = readSingleQueryParam(req, 'productId') as ProductId | undefined;
          if (!productId || productId.trim().length === 0) {
            throw new InventoryError(
              InventoryErrorCode.ValidationError,
              'Query parameter "productId" is required.',
            );
          }
          if (!batchProjectionService) {
            sendError(
              req,
              res,
              501,
              ApiErrorCode.NotImplemented,
              'Batch balance projection service is not configured.',
            );
            return;
          }
          const report = await batchProjectionService.reconcileBatchBalance(
            ctx,
            productId,
            req.params.batchId as BatchId,
          );
          sendSuccess(req, res, report, 200);
        } catch (err) {
          handleInventoryError(req, res, err, next);
        }
      })();
    },
  );

  router.get(
    '/transactions/:id/batch-legs',
    runRead(async (ctx, req) => {
      assertAllowedQueryParams(req, []);
      const transactionId = req.params.id as InventoryTransactionId;
      const transaction = await ledgerService.getPostedTransaction(ctx, transactionId);
      if (!transaction) {
        throw new InventoryError(InventoryErrorCode.NotFound, 'Posted transaction not found.');
      }
      const items = await ledgerService.getBatchLegsByTransactionId(ctx, transaction.id);
      return { transactionId: transaction.id, items, total: items.length };
    }),
  );

  router.get(
    '/movements/:id/batch-legs',
    runRead(async (ctx, req) => {
      assertAllowedQueryParams(req, []);
      const movementId = req.params.id as StockMovementId;
      const movement = await ledgerService.getPostedMovement(ctx, movementId);
      if (!movement) {
        throw new InventoryError(InventoryErrorCode.NotFound, 'Posted movement not found.');
      }
      const items = await ledgerService.getBatchLegsByMovementId(ctx, movement.id);
      return { movementId: movement.id, items, total: items.length };
    }),
  );

  router.get(
    '/products/:productId/batch-balances',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
          if (!ctx) return;
          assertAllowedQueryParams(req, []);
          if (!batchProjectionService) {
            sendError(
              req,
              res,
              501,
              ApiErrorCode.NotImplemented,
              'Batch balance projection service is not configured.',
            );
            return;
          }
          const productId = req.params.productId as ProductId;
          const items = await batchProjectionService.listBatchBalancesByProduct(ctx, productId);
          sendSuccess(req, res, { productId, items, total: items.length }, 200);
        } catch (err) {
          handleInventoryError(req, res, err, next);
        }
      })();
    },
  );

  router.get(
    '/products/:productId/batch-reconciliation',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
          if (!ctx) return;
          assertAllowedQueryParams(req, []);
          if (!batchProjectionService) {
            sendError(
              req,
              res,
              501,
              ApiErrorCode.NotImplemented,
              'Batch balance projection service is not configured.',
            );
            return;
          }
          const report = await batchProjectionService.reconcileProductBatches(
            ctx,
            req.params.productId as ProductId,
          );
          sendSuccess(req, res, report, 200);
        } catch (err) {
          handleInventoryError(req, res, err, next);
        }
      })();
    },
  );

  // =========================================================================
  // 6. Read-Only FEFO Planning & Expiry Evaluation / Intelligence (P3.4.5/6/7)
  //    Never mutates ledger, batch records, or projection state.
  //    Never trusts client-supplied balances, expiry dates, or tie-breakers.
  // =========================================================================

  router.post('/fefo/plan', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, []);
        if (!batchRepository || !batchProjectionService) {
          sendError(
            req,
            res,
            501,
            ApiErrorCode.NotImplemented,
            'Batch repository and batch balance projection service are required for FEFO planning.',
          );
          return;
        }
        const body = assertPlainObject(req.body, 'body');
        assertAllowedBodyKeys(
          body,
          ['productId', 'requestedQuantity', 'baseUnitId', 'businessDate', 'businessTime', 'policy'],
          'body',
        );
        const productId = requireStringField(body, 'productId', 'body') as ProductId;
        const requestedQuantity = requireStringField(body, 'requestedQuantity', 'body');
        const baseUnitId =
          body.baseUnitId !== undefined
            ? (requireStringField(body, 'baseUnitId', 'body') as UnitId)
            : undefined;
        const businessDate =
          body.businessDate !== undefined
            ? requireStringField(body, 'businessDate', 'body')
            : undefined;
        const businessTime = parseOptionalBusinessTime(body.businessTime);
        const policy = parseFefoPolicy(body.policy);

        const { projectedEntries, projectionCompleteness } = await loadProjectedBatchDataset(
          ctx,
          productId,
        );
        const candidates: FefoBatchCandidate[] = [];
        for (const { batch, balance } of projectedEntries) {
          const verifiedReceiptSequence = await deriveVerifiedReceiptSequence(
            ctx,
            batch.identity.id,
          );
          candidates.push({ batch, balance, verifiedReceiptSequence });
        }

        const plan = planFefoAllocation({
          tenantId: ctx.targetTenantId,
          productId,
          ...(baseUnitId !== undefined ? { baseUnitId } : {}),
          requestedQuantity,
          ...(businessDate !== undefined ? { businessDate } : {}),
          ...(businessTime !== undefined ? { businessTime } : {}),
          policy,
          candidates,
          projectionCompleteness,
        });

        sendSuccess(req, res, plan, 200);
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  router.post('/expiry/evaluate', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, []);
        if (!batchRepository || !batchProjectionService) {
          sendError(
            req,
            res,
            501,
            ApiErrorCode.NotImplemented,
            'Batch repository and batch balance projection service are required for expiry evaluation.',
          );
          return;
        }
        const body = assertPlainObject(req.body, 'body');
        assertAllowedBodyKeys(
          body,
          ['productId', 'batchId', 'businessDate', 'businessTime', 'policy'],
          'body',
        );
        const productId = requireStringField(body, 'productId', 'body') as ProductId;
        const batchId = requireStringField(body, 'batchId', 'body') as BatchId;
        const businessDate =
          body.businessDate !== undefined
            ? requireStringField(body, 'businessDate', 'body')
            : undefined;
        const businessTime = parseOptionalBusinessTime(body.businessTime);
        const policy = parseExpiryPolicy(body.policy);

        const batch = await batchRepository.getBatchById(ctx.targetTenantId, batchId);
        if (!batch || batch.identity.productId !== productId) {
          throw new InventoryError(InventoryErrorCode.NotFound, 'Batch record not found.');
        }
        const balance = await batchProjectionService.getBatchBalance(ctx, productId, batchId);
        if (!balance) {
          await throwMissingBatchProjectionOrNotFound(ctx, productId, batchId, true);
        }
        const legSummary = await summarizeCommittedBatchLegs(ctx, productId, batchId);

        const evaluation = evaluateBatchExpiry({
          principal: ctx.principal,
          tenantId: ctx.targetTenantId,
          ...(businessDate !== undefined ? { businessDate } : {}),
          ...(businessTime !== undefined ? { businessTime } : {}),
          policy,
          candidate: {
            batch,
            balance: balance!,
            latestAuthoritativeBatchSequence: legSummary.latestCommittedSequence,
          },
        });

        sendSuccess(req, res, evaluation, 200);
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  router.post('/expiry/intelligence', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, []);
        if (!batchRepository || !batchProjectionService) {
          sendError(
            req,
            res,
            501,
            ApiErrorCode.NotImplemented,
            'Batch repository and batch balance projection service are required for expiry intelligence.',
          );
          return;
        }
        const body = assertPlainObject(req.body, 'body');
        assertAllowedBodyKeys(
          body,
          ['productId', 'businessDate', 'businessTime', 'policy'],
          'body',
        );
        const productId = requireStringField(body, 'productId', 'body') as ProductId;
        const businessDate =
          body.businessDate !== undefined
            ? requireStringField(body, 'businessDate', 'body')
            : undefined;
        const businessTime = parseOptionalBusinessTime(body.businessTime);
        const policy = parseExpiryPolicy(body.policy);

        const { projectedEntries, projectionCompleteness } = await loadProjectedBatchDataset(
          ctx,
          productId,
        );

        const candidates = [];
        for (const { batch, balance } of projectedEntries) {
          const legSummary = await summarizeCommittedBatchLegs(
            ctx,
            productId,
            batch.identity.id,
          );
          candidates.push({
            batch,
            balance,
            latestAuthoritativeBatchSequence: legSummary.latestCommittedSequence,
          });
        }

        const report = buildExpiryIntelligenceReport({
          principal: ctx.principal,
          tenantId: ctx.targetTenantId,
          ...(businessDate !== undefined ? { businessDate } : {}),
          ...(businessTime !== undefined ? { businessTime } : {}),
          policy,
          candidates,
          projectionCompleteness,
        });

        sendSuccess(
          req,
          res,
          {
            ...report,
            quarantineReleaseSafety: assessQuarantineReleaseSafety(),
          },
          200,
        );
      } catch (err) {
        handleInventoryError(req, res, err, next);
      }
    })();
  });

  return router;
}
