/**
 * Warehouse-Aware Stock Projection, Deterministic Rebuild & Read-Only
 * Reconciliation Extension (P3.6.5).
 *
 * ARCHITECTURAL BOUNDARY & NON-DUPLICATION:
 * - P3.3 `StockLedgerService` / `StockLedgerRepository` remains the SOLE
 *   authoritative source of stock history, movements, and batch-linked legs.
 * - P3.4 `planFefoAllocation` remains the SOLE batch/FEFO authority.
 * - P3.5 remains the SOLE reservation lifecycle and commitment authority.
 * - Existing P3.3 `(tenant, product)` and P3.4 `(tenant, product, batch)`
 *   projection tables/repositories cannot represent BOTH `warehouseId` AND
 *   discriminated `batch_tracked | non_batch` + `legacy_unassigned` positions
 *   without breaking their non-nullable legacy primary keys. This module
 *   extends the projection layer strictly as a read-optimized derived view over
 *   the existing `StockLedgerRepository` using P3.6.2 `InventoryPositionIdentity`
 *   and P3.6.4 `MovementWarehouseAttribution` — zero parallel ledger.
 *
 * STRICT SAFETY BOUNDARIES:
 * - Does NOT post inventory movements or enable warehouse-attributed posting
 *   (`WAREHOUSE_POSTING_DISABLED` remains strictly enforced in P3.3).
 * - Does NOT compute stock availability or reservation netting.
 * - NEVER assigns legacy unassigned movements to a default warehouse.
 * - NEVER treats missing projection as zero stock.
 * - NEVER treats highest observed sequence as proof of completeness.
 * - Read-only reconciliation NEVER mutates the ledger or repairs projections.
 * - Single-process ephemeral in-memory store ONLY (`isNonProductionAdapter = true`).
 *   NO PostgreSQL durability, MVCC snapshots, RLS, or distributed locking.
 */

import crypto from 'node:crypto';
import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import type {
  BatchId,
  BatchLinkedMovementRef,
  BatchProjectionCompleteness,
  UnprojectedCommittedBatchRef,
} from '../../../../src/shared/batchInventory.ts';
import {
  applyMovementToBalance,
  areWarehouseAttributionsEqual,
  DEFAULT_NEGATIVE_STOCK_POLICY,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryTransactionStatus,
  parseInventoryScaledQuantity,
  resolveMovementWarehouseAttribution,
  StockBucket,
  StockMovementDirection,
  validateMovementWarehouseAttribution,
  validatePositiveMovementQuantity,
  type InventoryTransactionId,
  type MovementWarehouseAttribution,
  type StockMovementId,
  type StockMovementRecord,
} from '../../../../src/shared/inventory.ts';
import { asScaledQuantity, serializeScaledQuantity } from '../../../../src/shared/quantity.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../src/shared/security.ts';
import type {
  InventoryPositionIdentity,
  InventoryPositionTrackingMode,
  WarehouseId,
} from '../../../../src/shared/warehouse.ts';
import type { StockLedgerRepository } from './repository.ts';

export const WAREHOUSE_PROJECTION_NAME = 'core_warehouse_position_balance_v1' as const;
export const WAREHOUSE_PROJECTION_SCHEMA_VERSION = 1 as const;

// ---------------------------------------------------------------------------
// Projection Position Identity (Attributed vs Legacy Unassigned, Batch vs Non-Batch)
// ---------------------------------------------------------------------------

export type WarehouseProjectionScope = 'attributed' | 'legacy_unassigned';

export type WarehouseProjectionPositionIdentity =
  | {
      readonly warehouseScope: 'attributed';
      readonly position: InventoryPositionIdentity;
    }
  | {
      readonly warehouseScope: 'legacy_unassigned';
      readonly trackingMode: InventoryPositionTrackingMode;
      readonly tenantId: TenantId;
      readonly warehouseId: null;
      readonly productId: ProductId;
      readonly batchId: BatchId | null;
    };

export interface WarehouseProjectionProcessedMarker {
  readonly positionKey: string;
  readonly movementId: StockMovementId;
  readonly transactionId: InventoryTransactionId;
  readonly sequence: string;
  readonly direction: StockMovementDirection;
  readonly bucket: StockBucket;
  readonly quantity: string;
  readonly reversesMovementId: StockMovementId | null;
  readonly payloadFingerprint: string;
  readonly processedAt: string;
}

export interface ProjectedWarehousePositionRecord {
  readonly positionKey: string;
  readonly projectionName: typeof WAREHOUSE_PROJECTION_NAME;
  readonly projectionSchemaVersion: typeof WAREHOUSE_PROJECTION_SCHEMA_VERSION;
  readonly identity: WarehouseProjectionPositionIdentity;
  readonly baseUnitId: UnitId;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
  readonly lastProcessedMovementId: StockMovementId | null;
  readonly lastProcessedSequence: string | null;
  readonly processedMovementCount: number;
  readonly processedSequences: readonly string[];
  readonly lastRebuildId: string | null;
  readonly version: number;
  readonly updatedAt: string;
}

export interface WarehouseProjectionRequestContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly targetTenantId: TenantId;
}

export type WarehousePositionFreshnessStatus =
  | 'fresh'
  | 'stale_behind'
  | 'ahead_conflict'
  | 'missing_projection'
  | 'unverifiable';

export interface WarehousePositionFreshnessResult {
  readonly status: WarehousePositionFreshnessStatus;
  readonly positionKey: string;
  readonly projectionLastSequence: string | null;
  readonly authoritativeMaxSequence: string | null;
  readonly reason: string;
}

export type WarehouseReconciliationDiscrepancyCode =
  | 'MISSING_PROJECTION'
  | 'UNEXPECTED_PROJECTION'
  | 'MISSING_MOVEMENTS'
  | 'UNEXPECTED_MOVEMENT'
  | 'CONFLICTING_MOVEMENT_PAYLOAD'
  | 'REVERSAL_WAREHOUSE_MISMATCH'
  | 'BUCKET_MISMATCH_AVAILABLE'
  | 'BUCKET_MISMATCH_UNAVAILABLE'
  | 'ON_HAND_MISMATCH'
  | 'NEGATIVE_BALANCE'
  | 'SEQUENCE_GAP'
  | 'STALE_CHECKPOINT'
  | 'AHEAD_CHECKPOINT'
  | 'UNVERIFIABLE_SEQUENCE';

export interface WarehouseReconciliationDiscrepancy {
  readonly code: WarehouseReconciliationDiscrepancyCode;
  readonly positionKey: string | null;
  readonly movementId: StockMovementId | null;
  readonly expected: string | null;
  readonly actual: string | null;
  readonly difference: string | null;
  readonly message: string;
}

export interface WarehouseProductCompletenessResult {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly status: 'complete' | 'incomplete_missing_projection' | 'unverified';
  readonly isComplete: boolean;
  readonly batchCompleteness: BatchProjectionCompleteness;
  readonly missingPositionKeys: readonly string[];
  readonly unprocessedMovementIds: readonly StockMovementId[];
  readonly sequenceGaps: readonly {
    readonly expected: string;
    readonly actual: string;
    readonly movementId: StockMovementId;
  }[];
  readonly attributedPositionCount: number;
  readonly legacyPositionCount: number;
  readonly reason: string | null;
}

export interface WarehouseProductReconciliationReport {
  readonly ok: boolean;
  readonly isReadOnly: true;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly checkedAt: string;
  readonly attributedPositionCount: number;
  readonly legacyUnassignedPositionCount: number;
  readonly batchPositionCount: number;
  readonly nonBatchPositionCount: number;
  readonly authoritativeMovementCount: number;
  readonly authoritativeMaxSequence: string | null;
  readonly completeness: WarehouseProductCompletenessResult;
  readonly discrepancies: readonly WarehouseReconciliationDiscrepancy[];
  readonly derivedPositions: readonly ProjectedWarehousePositionRecord[];
  readonly storedPositions: readonly ProjectedWarehousePositionRecord[];
}

export interface WarehouseIncrementalApplyOutcome {
  readonly ok: true;
  readonly applied: number;
  readonly skippedDuplicates: number;
  readonly positions: readonly ProjectedWarehousePositionRecord[];
}

export interface WarehouseRebuildOutcome {
  readonly rebuildId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly sourceMaxSequence: string | null;
  readonly processedMovementCount: number;
  readonly positionCount: number;
  readonly positions: readonly ProjectedWarehousePositionRecord[];
}

// ---------------------------------------------------------------------------
// Canonical Identity Key & Immutability Helpers
// ---------------------------------------------------------------------------

export function buildWarehouseProjectionPositionKey(
  identity: WarehouseProjectionPositionIdentity,
): string {
  if (identity.warehouseScope === 'attributed') {
    const p = identity.position;
    return JSON.stringify([
      WAREHOUSE_PROJECTION_NAME,
      'attributed',
      p.tenantId,
      p.warehouseId,
      p.productId,
      p.trackingMode,
      p.batchId,
    ]);
  }
  return JSON.stringify([
    WAREHOUSE_PROJECTION_NAME,
    'legacy_unassigned',
    identity.tenantId,
    null,
    identity.productId,
    identity.trackingMode,
    identity.batchId,
  ]);
}

function makeIdentity(params: {
  readonly attr: MovementWarehouseAttribution;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
}): WarehouseProjectionPositionIdentity {
  const trackingMode: InventoryPositionTrackingMode =
    params.batchId === null ? 'non_batch' : 'batch_tracked';

  if (params.attr.mode === 'attributed') {
    const position: InventoryPositionIdentity =
      params.batchId === null
        ? Object.freeze({
            trackingMode: 'non_batch',
            tenantId: params.tenantId,
            warehouseId: params.attr.warehouseRef.warehouseId,
            productId: params.productId,
            batchId: null,
          })
        : Object.freeze({
            trackingMode: 'batch_tracked',
            tenantId: params.tenantId,
            warehouseId: params.attr.warehouseRef.warehouseId,
            productId: params.productId,
            batchId: params.batchId,
          });
    return Object.freeze({ warehouseScope: 'attributed', position });
  }

  return Object.freeze({
    warehouseScope: 'legacy_unassigned',
    trackingMode,
    tenantId: params.tenantId,
    warehouseId: null,
    productId: params.productId,
    batchId: params.batchId,
  });
}

function extractIdentityCoords(identity: WarehouseProjectionPositionIdentity): {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly batchId: BatchId | null;
} {
  if (identity.warehouseScope === 'attributed') {
    return {
      tenantId: identity.position.tenantId,
      warehouseId: identity.position.warehouseId,
      productId: identity.position.productId,
      trackingMode: identity.position.trackingMode,
      batchId: identity.position.batchId,
    };
  }
  return {
    tenantId: identity.tenantId,
    warehouseId: null,
    productId: identity.productId,
    trackingMode: identity.trackingMode,
    batchId: identity.batchId,
  };
}

function freezeIdentity(
  identity: WarehouseProjectionPositionIdentity,
): WarehouseProjectionPositionIdentity {
  if (identity.warehouseScope === 'attributed') {
    return Object.freeze({
      warehouseScope: 'attributed',
      position: Object.freeze({ ...identity.position }),
    });
  }
  return Object.freeze({ ...identity });
}

function freezePosition(
  rec: ProjectedWarehousePositionRecord,
): ProjectedWarehousePositionRecord {
  return Object.freeze({
    ...rec,
    identity: freezeIdentity(rec.identity),
    processedSequences: Object.freeze([...rec.processedSequences]),
  });
}

function freezeMarker(
  marker: WarehouseProjectionProcessedMarker,
): WarehouseProjectionProcessedMarker {
  return Object.freeze({ ...marker });
}

function parsePositiveSeq(raw: string | null | undefined): bigint | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const val = BigInt(raw);
  return val > 0n ? val : null;
}

function computeMovementPayloadFingerprint(params: {
  readonly positionKey: string;
  readonly movementId: StockMovementId;
  readonly transactionId: InventoryTransactionId;
  readonly sequence: string;
  readonly direction: StockMovementDirection;
  readonly bucket: StockBucket;
  readonly quantity: string;
  readonly reversesMovementId: StockMovementId | null;
  readonly baseUnitId: UnitId;
}): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(params))
    .digest('hex');
}

function sortMarkersBySequence(
  markers: readonly WarehouseProjectionProcessedMarker[],
): readonly WarehouseProjectionProcessedMarker[] {
  return [...markers].sort((a, b) => {
    const sa = parsePositiveSeq(a.sequence) ?? 0n;
    const sb = parsePositiveSeq(b.sequence) ?? 0n;
    if (sa !== sb) return sa < sb ? -1 : 1;
    return a.movementId < b.movementId ? -1 : a.movementId > b.movementId ? 1 : 0;
  });
}

function detectSequenceGaps(orderedMovements: readonly StockMovementRecord[]): readonly {
  readonly expected: string;
  readonly actual: string;
  readonly movementId: StockMovementId;
}[] {
  const gaps: Array<{ expected: string; actual: string; movementId: StockMovementId }> = [];
  let expected = 1n;
  for (const mv of orderedMovements) {
    const seq = parsePositiveSeq(mv.sequence);
    if (seq === null) {
      gaps.push({ expected: expected.toString(), actual: String(mv.sequence), movementId: mv.id });
      continue;
    }
    if (seq !== expected) {
      gaps.push({ expected: expected.toString(), actual: seq.toString(), movementId: mv.id });
    }
    expected = seq + 1n;
  }
  return gaps;
}

// ---------------------------------------------------------------------------
// Non-Production In-Memory Store Adapter
// ---------------------------------------------------------------------------

interface TenantWarehouseProjectionState {
  readonly positionsByKey: Map<string, ProjectedWarehousePositionRecord>;
  readonly markersByPositionKey: Map<string, WarehouseProjectionProcessedMarker[]>;
  readonly attributionByMovementId: Map<StockMovementId, MovementWarehouseAttribution>;
}

function createTenantState(): TenantWarehouseProjectionState {
  return {
    positionsByKey: new Map(),
    markersByPositionKey: new Map(),
    attributionByMovementId: new Map(),
  };
}

/**
 * EXPLICITLY NON-PRODUCTION in-memory warehouse projection store (P3.6.5).
 * Process-local ephemeral state only — zero PostgreSQL durability, MVCC, RLS,
 * or cross-process concurrency guarantees.
 */
export class InMemoryWarehouseStockProjectionStore {
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, TenantWarehouseProjectionState>();

  private getState(tenantId: TenantId): TenantWarehouseProjectionState {
    let state = this.byTenant.get(tenantId);
    if (!state) {
      state = createTenantState();
      this.byTenant.set(tenantId, state);
    }
    return state;
  }

  getPosition(
    tenantId: TenantId,
    positionKey: string,
  ): ProjectedWarehousePositionRecord | null {
    const found = this.byTenant.get(tenantId)?.positionsByKey.get(positionKey);
    return found ? freezePosition(found) : null;
  }

  listPositionsByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): readonly ProjectedWarehousePositionRecord[] {
    const state = this.byTenant.get(tenantId);
    if (!state) return Object.freeze([]);
    const matches = [...state.positionsByKey.values()]
      .filter((p) => extractIdentityCoords(p.identity).productId === productId)
      .sort((a, b) => (a.positionKey < b.positionKey ? -1 : a.positionKey > b.positionKey ? 1 : 0))
      .map(freezePosition);
    return Object.freeze(matches);
  }

  getMarkers(
    tenantId: TenantId,
    positionKey: string,
  ): readonly WarehouseProjectionProcessedMarker[] {
    const list = this.byTenant.get(tenantId)?.markersByPositionKey.get(positionKey);
    return list ? Object.freeze(list.map(freezeMarker)) : Object.freeze([]);
  }

  getRecordedAttributionByMovementId(
    tenantId: TenantId,
    movementId: StockMovementId,
  ): MovementWarehouseAttribution | null {
    const attr = this.byTenant.get(tenantId)?.attributionByMovementId.get(movementId);
    if (!attr) return null;
    return attr.mode === 'attributed'
      ? Object.freeze({ mode: 'attributed', warehouseRef: Object.freeze({ ...attr.warehouseRef }) })
      : Object.freeze({ mode: 'legacy_unassigned', warehouseRef: null });
  }

  setPositionAndMarkers(
    tenantId: TenantId,
    position: ProjectedWarehousePositionRecord,
    markers: readonly WarehouseProjectionProcessedMarker[],
    movementAttribution?: { readonly movementId: StockMovementId; readonly attribution: MovementWarehouseAttribution },
  ): void {
    const state = this.getState(tenantId);
    state.positionsByKey.set(position.positionKey, freezePosition(position));
    state.markersByPositionKey.set(
      position.positionKey,
      sortMarkersBySequence(markers).map(freezeMarker),
    );
    if (movementAttribution) {
      state.attributionByMovementId.set(
        movementAttribution.movementId,
        movementAttribution.attribution.mode === 'attributed'
          ? Object.freeze({
              mode: 'attributed',
              warehouseRef: Object.freeze({ ...movementAttribution.attribution.warehouseRef }),
            })
          : Object.freeze({ mode: 'legacy_unassigned', warehouseRef: null }),
      );
    }
  }

  replaceProductPositions(
    tenantId: TenantId,
    productId: ProductId,
    entries: readonly {
      readonly position: ProjectedWarehousePositionRecord;
      readonly markers: readonly WarehouseProjectionProcessedMarker[];
    }[],
    attributions: ReadonlyMap<StockMovementId, MovementWarehouseAttribution>,
  ): void {
    const state = this.getState(tenantId);
    for (const [key, pos] of [...state.positionsByKey.entries()]) {
      if (extractIdentityCoords(pos.identity).productId === productId) {
        state.positionsByKey.delete(key);
        state.markersByPositionKey.delete(key);
      }
    }
    for (const entry of entries) {
      state.positionsByKey.set(entry.position.positionKey, freezePosition(entry.position));
      state.markersByPositionKey.set(
        entry.position.positionKey,
        sortMarkersBySequence(entry.markers).map(freezeMarker),
      );
    }
    for (const [mvId, attr] of attributions.entries()) {
      state.attributionByMovementId.set(
        mvId,
        attr.mode === 'attributed'
          ? Object.freeze({ mode: 'attributed', warehouseRef: Object.freeze({ ...attr.warehouseRef }) })
          : Object.freeze({ mode: 'legacy_unassigned', warehouseRef: null }),
      );
    }
  }

  /**
   * TEST-ONLY helper simulating projection corruption/drift without touching
   * the authoritative ledger.
   */
  __testOnlyOverwritePosition(position: ProjectedWarehousePositionRecord): void {
    const state = this.getState(extractIdentityCoords(position.identity).tenantId);
    state.positionsByKey.set(position.positionKey, freezePosition(position));
  }
}

// ---------------------------------------------------------------------------
// Freshness Evaluation (Strictly Separate from Completeness & Reconciliation)
// ---------------------------------------------------------------------------

export function evaluateWarehousePositionFreshness(
  positionKey: string,
  stored: ProjectedWarehousePositionRecord | null,
  authoritativeMaxSequence: string | null | undefined,
): WarehousePositionFreshnessResult {
  if (!stored) {
    return Object.freeze({
      status: 'missing_projection',
      positionKey,
      projectionLastSequence: null,
      authoritativeMaxSequence: authoritativeMaxSequence ?? null,
      reason: 'Projection record is missing; missing projection never implies zero stock.',
    });
  }
  const authSeq = parsePositiveSeq(authoritativeMaxSequence ?? null);
  const projSeq = parsePositiveSeq(stored.lastProcessedSequence);
  if (authSeq === null || projSeq === null) {
    return Object.freeze({
      status: 'unverifiable',
      positionKey,
      projectionLastSequence: stored.lastProcessedSequence,
      authoritativeMaxSequence: authoritativeMaxSequence ?? null,
      reason: 'Authoritative or projected sequence checkpoint is missing or invalid.',
    });
  }
  if (projSeq < authSeq) {
    return Object.freeze({
      status: 'stale_behind',
      positionKey,
      projectionLastSequence: stored.lastProcessedSequence,
      authoritativeMaxSequence: authSeq.toString(),
      reason: `Projection checkpoint (${projSeq.toString()}) lags authoritative sequence (${authSeq.toString()}).`,
    });
  }
  if (projSeq > authSeq) {
    return Object.freeze({
      status: 'ahead_conflict',
      positionKey,
      projectionLastSequence: stored.lastProcessedSequence,
      authoritativeMaxSequence: authSeq.toString(),
      reason: `Projection checkpoint (${projSeq.toString()}) exceeds authoritative sequence (${authSeq.toString()}).`,
    });
  }
  return Object.freeze({
    status: 'fresh',
    positionKey,
    projectionLastSequence: projSeq.toString(),
    authoritativeMaxSequence: authSeq.toString(),
    reason: 'Projection checkpoint matches authoritative sequence.',
  });
}

// ---------------------------------------------------------------------------
// Projection Processing, Deterministic Rebuild & Read-Only Reconciliation
// ---------------------------------------------------------------------------

interface DerivedAccumulator {
  readonly positionKey: string;
  readonly identity: WarehouseProjectionPositionIdentity;
  readonly baseUnitId: UnitId;
  available: bigint;
  unavailable: bigint;
  markers: WarehouseProjectionProcessedMarker[];
  processedSequences: string[];
  lastMovementId: StockMovementId | null;
  lastSequence: bigint | null;
}

interface MovementLegPlan {
  readonly identity: WarehouseProjectionPositionIdentity;
  readonly positionKey: string;
  readonly quantity: string;
  readonly baseUnitId: UnitId;
}

function authorize(
  ctx: WarehouseProjectionRequestContext,
  permission: PermissionCode,
  isStateMutating: boolean,
): TenantId {
  if (!ctx?.principal) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'Authenticated principal is required for warehouse projection operations.',
    );
  }
  const guard = evaluateGovernanceGuard({
    principal: ctx.principal,
    targetTenantId: ctx.targetTenantId,
    requiredPermission: permission,
    isStateMutating,
  });
  if (!guard.allowed) {
    throw new InventoryError(InventoryErrorCode.TenantMismatch, guard.reason);
  }
  return ctx.targetTenantId;
}

function expandMovementToLegPlans(
  movement: StockMovementRecord,
  batchLegs: readonly BatchLinkedMovementRef[],
  tenantId: TenantId,
): { readonly attribution: MovementWarehouseAttribution; readonly legs: readonly MovementLegPlan[] } {
  if (movement.tenantId !== tenantId) {
    throw new InventoryError(InventoryErrorCode.TenantMismatch, 'Movement tenantId mismatch.');
  }
  const seq = parsePositiveSeq(movement.sequence);
  if (seq === null) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Movement "${movement.id}" requires a strictly positive sequence string.`,
    );
  }
  const qtyRes = validatePositiveMovementQuantity(movement.quantity, `movement(${movement.id}).quantity`);
  if (!qtyRes.valid) {
    throw new InventoryError(qtyRes.code, qtyRes.message, qtyRes.details);
  }

  if (movement.warehouseAttribution !== undefined) {
    const whRes = validateMovementWarehouseAttribution(
      movement.warehouseAttribution,
      tenantId,
      `movement(${movement.id}).warehouseAttribution`,
    );
    if (!whRes.valid) {
      throw new InventoryError(whRes.code, whRes.message, whRes.details);
    }
  }
  const attribution = resolveMovementWarehouseAttribution(movement);

  if (batchLegs.length === 0) {
    const identity = makeIdentity({
      attr: attribution,
      tenantId,
      productId: movement.productId,
      batchId: null,
    });
    return {
      attribution,
      legs: [
        {
          identity,
          positionKey: buildWarehouseProjectionPositionKey(identity),
          quantity: movement.quantity,
          baseUnitId: movement.baseUnitId,
        },
      ],
    };
  }

  const seenBatches = new Set<string>();
  let legSum = 0n;
  const legs: MovementLegPlan[] = [];
  for (const leg of batchLegs) {
    if (
      leg.tenantId !== tenantId ||
      leg.movementId !== movement.id ||
      leg.transactionId !== movement.transactionId ||
      leg.productId !== movement.productId ||
      leg.baseUnitId !== movement.baseUnitId ||
      leg.direction !== movement.direction ||
      leg.bucket !== movement.bucket
    ) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Batch leg for movement "${movement.id}" conflicts with parent movement identity.`,
      );
    }
    if (seenBatches.has(leg.batchId)) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Duplicate batch leg "${leg.batchId}" for movement "${movement.id}".`,
      );
    }
    seenBatches.add(leg.batchId);
    const legQtyRes = validatePositiveMovementQuantity(leg.quantity, `batchLeg(${leg.batchId}).quantity`);
    if (!legQtyRes.valid) {
      throw new InventoryError(legQtyRes.code, legQtyRes.message, legQtyRes.details);
    }
    legSum += legQtyRes.value;

    const identity = makeIdentity({
      attr: attribution,
      tenantId,
      productId: movement.productId,
      batchId: leg.batchId,
    });
    legs.push({
      identity,
      positionKey: buildWarehouseProjectionPositionKey(identity),
      quantity: leg.quantity,
      baseUnitId: leg.baseUnitId,
    });
  }

  if (legSum !== qtyRes.value) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Batch leg sum (${legSum.toString()}) does not equal parent movement quantity (${qtyRes.value.toString()}).`,
    );
  }

  return { attribution, legs };
}

function deriveAuthoritativePositions(params: {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly movements: readonly StockMovementRecord[];
  readonly batchLegsByMovementId: ReadonlyMap<StockMovementId, readonly BatchLinkedMovementRef[]>;
  readonly timestamp: string;
  readonly rebuildId: string | null;
}): {
  readonly accumulators: Map<string, DerivedAccumulator>;
  readonly attributions: Map<StockMovementId, MovementWarehouseAttribution>;
  readonly orderedMovements: readonly StockMovementRecord[];
  readonly sequenceGaps: readonly {
    readonly expected: string;
    readonly actual: string;
    readonly movementId: StockMovementId;
  }[];
  readonly maxSequence: string | null;
  readonly discrepancies: WarehouseReconciliationDiscrepancy[];
} {
  const discrepancies: WarehouseReconciliationDiscrepancy[] = [];
  const seenMovementIds = new Set<StockMovementId>();

  for (const mv of params.movements) {
    if (seenMovementIds.has(mv.id)) {
      discrepancies.push({
        code: 'CONFLICTING_MOVEMENT_PAYLOAD',
        positionKey: null,
        movementId: mv.id,
        expected: 'unique movementId',
        actual: mv.id,
        difference: null,
        message: `Duplicate movementId "${mv.id}" returned from authoritative ledger.`,
      });
    }
    seenMovementIds.add(mv.id);
  }

  const orderedMovements = [...params.movements].sort((a, b) => {
    const sa = parsePositiveSeq(a.sequence) ?? 0n;
    const sb = parsePositiveSeq(b.sequence) ?? 0n;
    if (sa !== sb) return sa < sb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const sequenceGaps = detectSequenceGaps(orderedMovements);
  for (const gap of sequenceGaps) {
    discrepancies.push({
      code: 'SEQUENCE_GAP',
      positionKey: null,
      movementId: gap.movementId,
      expected: gap.expected,
      actual: gap.actual,
      difference: null,
      message: `Sequence gap detected for product "${params.productId}": expected ${gap.expected}, got ${gap.actual}.`,
    });
  }

  const accumulators = new Map<string, DerivedAccumulator>();
  const attributions = new Map<StockMovementId, MovementWarehouseAttribution>();
  let maxSeq: bigint | null = null;

  for (const mv of orderedMovements) {
    const seq = parsePositiveSeq(mv.sequence);
    if (seq === null) {
      discrepancies.push({
        code: 'UNVERIFIABLE_SEQUENCE',
        positionKey: null,
        movementId: mv.id,
        expected: 'positive integer',
        actual: String(mv.sequence),
        difference: null,
        message: `Movement "${mv.id}" has missing or invalid sequence.`,
      });
      continue;
    }
    if (maxSeq === null || seq > maxSeq) maxSeq = seq;

    const legs = params.batchLegsByMovementId.get(mv.id) ?? [];
    const { attribution, legs: expanded } = expandMovementToLegPlans(mv, legs, params.tenantId);

    // Check reversal preserves original warehouse identity
    if (mv.reversesMovementId !== null) {
      const origAttr = attributions.get(mv.reversesMovementId);
      if (origAttr && !areWarehouseAttributionsEqual(origAttr, attribution)) {
        discrepancies.push({
          code: 'REVERSAL_WAREHOUSE_MISMATCH',
          positionKey: null,
          movementId: mv.id,
          expected: JSON.stringify(origAttr),
          actual: JSON.stringify(attribution),
          difference: null,
          message: `Reversal movement "${mv.id}" does not preserve original warehouse attribution of "${mv.reversesMovementId}".`,
        });
      }
    }
    attributions.set(mv.id, attribution);

    for (const leg of expanded) {
      let acc = accumulators.get(leg.positionKey);
      if (!acc) {
        acc = {
          positionKey: leg.positionKey,
          identity: leg.identity,
          baseUnitId: leg.baseUnitId,
          available: 0n,
          unavailable: 0n,
          markers: [],
          processedSequences: [],
          lastMovementId: null,
          lastSequence: null,
        };
        accumulators.set(leg.positionKey, acc);
      }

      const applied = applyMovementToBalance({
        availableQty: asScaledQuantity(acc.available),
        unavailableQty: asScaledQuantity(acc.unavailable),
        bucket: mv.bucket,
        direction: mv.direction,
        quantity: asScaledQuantity(BigInt(leg.quantity)),
        negativeStockPolicy: DEFAULT_NEGATIVE_STOCK_POLICY,
      });
      if (!applied.valid) {
        discrepancies.push({
          code: 'NEGATIVE_BALANCE',
          positionKey: leg.positionKey,
          movementId: mv.id,
          expected: '>= 0',
          actual: 'negative',
          difference: null,
          message: applied.message,
        });
        continue;
      }

      acc.available = applied.value.availableAfter;
      acc.unavailable = applied.value.unavailableAfter;
      acc.lastMovementId = mv.id;
      acc.lastSequence = seq;
      acc.processedSequences.push(seq.toString());
      acc.markers.push({
        positionKey: leg.positionKey,
        movementId: mv.id,
        transactionId: mv.transactionId,
        sequence: seq.toString(),
        direction: mv.direction,
        bucket: mv.bucket,
        quantity: leg.quantity,
        reversesMovementId: mv.reversesMovementId,
        payloadFingerprint: computeMovementPayloadFingerprint({
          positionKey: leg.positionKey,
          movementId: mv.id,
          transactionId: mv.transactionId,
          sequence: seq.toString(),
          direction: mv.direction,
          bucket: mv.bucket,
          quantity: leg.quantity,
          reversesMovementId: mv.reversesMovementId,
          baseUnitId: leg.baseUnitId,
        }),
        processedAt: params.timestamp,
      });
    }
  }

  return {
    accumulators,
    attributions,
    orderedMovements,
    sequenceGaps,
    maxSequence: maxSeq === null ? null : maxSeq.toString(),
    discrepancies,
  };
}

function finalizePositionRecord(
  acc: DerivedAccumulator,
  timestamp: string,
  rebuildId: string | null,
  version: number,
): ProjectedWarehousePositionRecord {
  const onHand = acc.available + acc.unavailable;
  return freezePosition({
    positionKey: acc.positionKey,
    projectionName: WAREHOUSE_PROJECTION_NAME,
    projectionSchemaVersion: WAREHOUSE_PROJECTION_SCHEMA_VERSION,
    identity: acc.identity,
    baseUnitId: acc.baseUnitId,
    availableQty: serializeScaledQuantity(asScaledQuantity(acc.available)),
    unavailableQty: serializeScaledQuantity(asScaledQuantity(acc.unavailable)),
    onHandQty: serializeScaledQuantity(asScaledQuantity(onHand)),
    lastProcessedMovementId: acc.lastMovementId,
    lastProcessedSequence: acc.lastSequence === null ? null : acc.lastSequence.toString(),
    processedMovementCount: acc.markers.length,
    processedSequences: acc.processedSequences,
    lastRebuildId: rebuildId,
    version,
    updatedAt: timestamp,
  });
}

export class WarehouseStockProjectionService {
  private readonly ledgerRepository: StockLedgerRepository;
  private readonly store: InMemoryWarehouseStockProjectionStore;
  private readonly clock: () => string;
  private readonly generateRebuildId: () => string;

  constructor(options: {
    readonly ledgerRepository: StockLedgerRepository;
    readonly store: InMemoryWarehouseStockProjectionStore;
    readonly clock?: () => string;
    readonly generateRebuildId?: () => string;
  }) {
    this.ledgerRepository = options.ledgerRepository;
    this.store = options.store;
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.generateRebuildId = options.generateRebuildId ?? (() => `wh-rebuild-${crypto.randomUUID()}`);
  }

  /**
   * Idempotently apply a committed movement (and its optional batch legs) to
   * warehouse-aware positions. Rejects conflicting duplicate payloads and
   * reversal warehouse mismatches without partial state mutation.
   */
  applyMovementIncremental(
    ctx: WarehouseProjectionRequestContext,
    movement: StockMovementRecord,
    batchLegs: readonly BatchLinkedMovementRef[] = [],
  ): WarehouseIncrementalApplyOutcome {
    const tenantId = authorize(ctx, INVENTORY_PERMISSIONS.WRITE, true);
    const { attribution, legs } = expandMovementToLegPlans(movement, batchLegs, tenantId);

    // Check reversal warehouse preservation against any previously processed original movement.
    if (movement.reversesMovementId !== null) {
      const priorAttr = this.store.getRecordedAttributionByMovementId(
        tenantId,
        movement.reversesMovementId,
      );
      if (priorAttr && !areWarehouseAttributionsEqual(priorAttr, attribution)) {
        throw new InventoryError(
          InventoryErrorCode.WarehouseMismatch,
          `Reversal movement "${movement.id}" warehouse attribution does not match original movement "${movement.reversesMovementId}".`,
        );
      }
    }

    const seq = parsePositiveSeq(movement.sequence)!;
    const now = this.clock();

    // Stage all updates & validate conflicts/negative balances BEFORE committing any leg.
    const staged: Array<{
      readonly nextPos: ProjectedWarehousePositionRecord;
      readonly nextMarkers: readonly WarehouseProjectionProcessedMarker[];
      readonly skipped: boolean;
    }> = [];

    for (const leg of legs) {
      const existingPos = this.store.getPosition(tenantId, leg.positionKey);
      const existingMarkers = this.store.getMarkers(tenantId, leg.positionKey);
      const fingerprint = computeMovementPayloadFingerprint({
        positionKey: leg.positionKey,
        movementId: movement.id,
        transactionId: movement.transactionId,
        sequence: seq.toString(),
        direction: movement.direction,
        bucket: movement.bucket,
        quantity: leg.quantity,
        reversesMovementId: movement.reversesMovementId,
        baseUnitId: leg.baseUnitId,
      });

      const priorMarker = existingMarkers.find((m) => m.movementId === movement.id);
      if (priorMarker) {
        if (priorMarker.payloadFingerprint !== fingerprint) {
          throw new InventoryError(
            InventoryErrorCode.IdempotencyConflict,
            `Conflicting duplicate movement "${movement.id}" detected for position "${leg.positionKey}".`,
          );
        }
        staged.push({
          nextPos: existingPos!,
          nextMarkers: existingMarkers,
          skipped: true,
        });
        continue;
      }

      const prevAvail = existingPos ? BigInt(existingPos.availableQty) : 0n;
      const prevUnavail = existingPos ? BigInt(existingPos.unavailableQty) : 0n;
      const applied = applyMovementToBalance({
        availableQty: asScaledQuantity(prevAvail),
        unavailableQty: asScaledQuantity(prevUnavail),
        bucket: movement.bucket,
        direction: movement.direction,
        quantity: asScaledQuantity(BigInt(leg.quantity)),
        negativeStockPolicy: DEFAULT_NEGATIVE_STOCK_POLICY,
      });
      if (!applied.valid) {
        throw new InventoryError(applied.code, applied.message, applied.details);
      }

      const marker: WarehouseProjectionProcessedMarker = {
        positionKey: leg.positionKey,
        movementId: movement.id,
        transactionId: movement.transactionId,
        sequence: seq.toString(),
        direction: movement.direction,
        bucket: movement.bucket,
        quantity: leg.quantity,
        reversesMovementId: movement.reversesMovementId,
        payloadFingerprint: fingerprint,
        processedAt: now,
      };
      const nextMarkers = sortMarkersBySequence([...existingMarkers, marker]);
      const lastMarker = nextMarkers[nextMarkers.length - 1];
      const nextPos = freezePosition({
        positionKey: leg.positionKey,
        projectionName: WAREHOUSE_PROJECTION_NAME,
        projectionSchemaVersion: WAREHOUSE_PROJECTION_SCHEMA_VERSION,
        identity: leg.identity,
        baseUnitId: leg.baseUnitId,
        availableQty: serializeScaledQuantity(asScaledQuantity(applied.value.availableAfter)),
        unavailableQty: serializeScaledQuantity(asScaledQuantity(applied.value.unavailableAfter)),
        onHandQty: serializeScaledQuantity(
          asScaledQuantity(applied.value.availableAfter + applied.value.unavailableAfter),
        ),
        lastProcessedMovementId: lastMarker.movementId,
        lastProcessedSequence: lastMarker.sequence,
        processedMovementCount: nextMarkers.length,
        processedSequences: nextMarkers.map((m) => m.sequence),
        lastRebuildId: existingPos?.lastRebuildId ?? null,
        version: (existingPos?.version ?? 0) + 1,
        updatedAt: now,
      });
      staged.push({ nextPos, nextMarkers, skipped: false });
    }

    let appliedCount = 0;
    let skippedCount = 0;
    const outputPositions: ProjectedWarehousePositionRecord[] = [];
    for (const item of staged) {
      if (item.skipped) {
        skippedCount += 1;
      } else {
        appliedCount += 1;
        this.store.setPositionAndMarkers(tenantId, item.nextPos, item.nextMarkers, {
          movementId: movement.id,
          attribution,
        });
      }
      outputPositions.push(item.nextPos);
    }

    return Object.freeze({
      ok: true,
      applied: appliedCount,
      skippedDuplicates: skippedCount,
      positions: Object.freeze(outputPositions),
    });
  }

  /**
   * Deterministically rebuild all warehouse-aware positions for a single
   * `(tenantId, productId)` directly from the authoritative `StockLedgerRepository`.
   */
  async rebuildProductFromLedger(
    ctx: WarehouseProjectionRequestContext,
    productId: ProductId,
  ): Promise<WarehouseRebuildOutcome> {
    const tenantId = authorize(ctx, INVENTORY_PERMISSIONS.WRITE, true);
    const movements = await this.ledgerRepository.getPostedMovementsByProduct(tenantId, productId);
    const batchLegsByMovementId = new Map<StockMovementId, readonly BatchLinkedMovementRef[]>();
    for (const mv of movements) {
      const tx = await this.ledgerRepository.getPostedTransactionById(tenantId, mv.transactionId);
      if (!tx || tx.status !== InventoryTransactionStatus.Posted) {
        throw new InventoryError(
          InventoryErrorCode.InvariantViolation,
          `Movement "${mv.id}" does not belong to a posted transaction.`,
        );
      }
      const legs = await this.ledgerRepository.getBatchLegsByMovementId(tenantId, mv.id);
      if (legs.length > 0) batchLegsByMovementId.set(mv.id, legs);
    }

    const rebuildId = this.generateRebuildId();
    const now = this.clock();
    const derived = deriveAuthoritativePositions({
      tenantId,
      productId,
      movements,
      batchLegsByMovementId,
      timestamp: now,
      rebuildId,
    });

    if (derived.discrepancies.length > 0) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Cannot rebuild product "${productId}": authoritative ledger validation failed (${derived.discrepancies[0].code}: ${derived.discrepancies[0].message}).`,
      );
    }

    const entries = [...derived.accumulators.values()]
      .sort((a, b) => (a.positionKey < b.positionKey ? -1 : a.positionKey > b.positionKey ? 1 : 0))
      .map((acc) => ({
        position: finalizePositionRecord(acc, now, rebuildId, 1),
        markers: acc.markers,
      }));

    this.store.replaceProductPositions(tenantId, productId, entries, derived.attributions);

    return Object.freeze({
      rebuildId,
      tenantId,
      productId,
      sourceMaxSequence: derived.maxSequence,
      processedMovementCount: movements.length,
      positionCount: entries.length,
      positions: Object.freeze(entries.map((e) => e.position)),
    });
  }

  /**
   * Strictly READ-ONLY reconciliation comparing authoritative ledger movements
   * and batch legs against stored warehouse-aware projections.
   * NEVER mutates the ledger or repairs projection state.
   */
  async reconcileProductReadOnly(
    ctx: WarehouseProjectionRequestContext,
    productId: ProductId,
  ): Promise<WarehouseProductReconciliationReport> {
    const tenantId = authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    const movements = await this.ledgerRepository.getPostedMovementsByProduct(tenantId, productId);
    const batchLegsByMovementId = new Map<StockMovementId, readonly BatchLinkedMovementRef[]>();
    for (const mv of movements) {
      const legs = await this.ledgerRepository.getBatchLegsByMovementId(tenantId, mv.id);
      if (legs.length > 0) batchLegsByMovementId.set(mv.id, legs);
    }

    const now = this.clock();
    const derived = deriveAuthoritativePositions({
      tenantId,
      productId,
      movements,
      batchLegsByMovementId,
      timestamp: now,
      rebuildId: null,
    });

    const discrepancies: WarehouseReconciliationDiscrepancy[] = [...derived.discrepancies];
    const derivedPositions = [...derived.accumulators.values()]
      .sort((a, b) => (a.positionKey < b.positionKey ? -1 : a.positionKey > b.positionKey ? 1 : 0))
      .map((acc) => finalizePositionRecord(acc, now, null, 1));

    const storedPositions = this.store.listPositionsByProduct(tenantId, productId);
    const storedByKey = new Map(storedPositions.map((p) => [p.positionKey, p]));
    const derivedByKey = new Map(derivedPositions.map((p) => [p.positionKey, p]));

    const missingPositionKeys: string[] = [];
    const unprocessedMovementIds = new Set<StockMovementId>();
    const unprojectedBatches: UnprojectedCommittedBatchRef[] = [];

    for (const exp of derivedPositions) {
      const actual = storedByKey.get(exp.positionKey);
      const coords = extractIdentityCoords(exp.identity);
      if (!actual) {
        missingPositionKeys.push(exp.positionKey);
        const expMarkers = derived.accumulators.get(exp.positionKey)!.markers;
        for (const m of expMarkers) unprocessedMovementIds.add(m.movementId);
        if (coords.batchId !== null) {
          unprojectedBatches.push({
            batchId: coords.batchId,
            batchNumber: coords.batchId,
            committedLegCount: expMarkers.length,
            latestCommittedSequence: exp.lastProcessedSequence,
          });
        }
        discrepancies.push({
          code: 'MISSING_PROJECTION',
          positionKey: exp.positionKey,
          movementId: null,
          expected: exp.onHandQty,
          actual: null,
          difference: null,
          message: `Missing projection for position ${exp.positionKey}; missing projection must not be treated as zero stock.`,
        });
        continue;
      }

      const expMarkers = derived.accumulators.get(exp.positionKey)!.markers;
      const actMarkers = this.store.getMarkers(tenantId, exp.positionKey);
      const expByMv = new Map(expMarkers.map((m) => [m.movementId, m]));
      const actByMv = new Map(actMarkers.map((m) => [m.movementId, m]));

      for (const [mvId, em] of expByMv.entries()) {
        const am = actByMv.get(mvId);
        if (!am) {
          unprocessedMovementIds.add(mvId);
          discrepancies.push({
            code: 'MISSING_MOVEMENTS',
            positionKey: exp.positionKey,
            movementId: mvId,
            expected: em.sequence,
            actual: null,
            difference: null,
            message: `Movement "${mvId}" (seq ${em.sequence}) is missing from projection "${exp.positionKey}".`,
          });
        } else if (am.payloadFingerprint !== em.payloadFingerprint) {
          discrepancies.push({
            code: 'CONFLICTING_MOVEMENT_PAYLOAD',
            positionKey: exp.positionKey,
            movementId: mvId,
            expected: em.payloadFingerprint,
            actual: am.payloadFingerprint,
            difference: null,
            message: `Stored marker fingerprint conflicts with authoritative ledger for movement "${mvId}".`,
          });
        }
      }
      for (const mvId of actByMv.keys()) {
        if (!expByMv.has(mvId)) {
          discrepancies.push({
            code: 'UNEXPECTED_MOVEMENT',
            positionKey: exp.positionKey,
            movementId: mvId,
            expected: null,
            actual: mvId,
            difference: null,
            message: `Stored projection contains movement "${mvId}" absent from authoritative ledger.`,
          });
        }
      }

      // Check freshness checkpoint explicitly (separate from highest sequence assumption)
      const freshness = evaluateWarehousePositionFreshness(
        exp.positionKey,
        actual,
        exp.lastProcessedSequence,
      );
      if (freshness.status === 'stale_behind') {
        discrepancies.push({
          code: 'STALE_CHECKPOINT',
          positionKey: exp.positionKey,
          movementId: null,
          expected: freshness.authoritativeMaxSequence,
          actual: freshness.projectionLastSequence,
          difference: null,
          message: freshness.reason,
        });
      } else if (freshness.status === 'ahead_conflict') {
        discrepancies.push({
          code: 'AHEAD_CHECKPOINT',
          positionKey: exp.positionKey,
          movementId: null,
          expected: freshness.authoritativeMaxSequence,
          actual: freshness.projectionLastSequence,
          difference: null,
          message: freshness.reason,
        });
      }

      const expAvail = BigInt(exp.availableQty);
      const actAvail = parseInventoryScaledQuantity(actual.availableQty, {
        allowNegative: true,
        fieldName: 'availableQty',
      });
      if (actAvail.valid && actAvail.value < 0n) {
        discrepancies.push({
          code: 'NEGATIVE_BALANCE',
          positionKey: exp.positionKey,
          movementId: null,
          expected: '>= 0',
          actual: actual.availableQty,
          difference: null,
          message: `Stored projection availableQty (${actual.availableQty}) is negative.`,
        });
      }
      if (!actAvail.valid || actAvail.value !== expAvail) {
        discrepancies.push({
          code: 'BUCKET_MISMATCH_AVAILABLE',
          positionKey: exp.positionKey,
          movementId: null,
          expected: exp.availableQty,
          actual: actual.availableQty,
          difference: actAvail.valid ? (actAvail.value - expAvail).toString() : null,
          message: `Available quantity mismatch for position "${exp.positionKey}".`,
        });
      }

      const expUnavail = BigInt(exp.unavailableQty);
      const actUnavail = parseInventoryScaledQuantity(actual.unavailableQty, {
        allowNegative: true,
        fieldName: 'unavailableQty',
      });
      if (!actUnavail.valid || actUnavail.value !== expUnavail) {
        discrepancies.push({
          code: 'BUCKET_MISMATCH_UNAVAILABLE',
          positionKey: exp.positionKey,
          movementId: null,
          expected: exp.unavailableQty,
          actual: actual.unavailableQty,
          difference: actUnavail.valid ? (actUnavail.value - expUnavail).toString() : null,
          message: `Unavailable quantity mismatch for position "${exp.positionKey}".`,
        });
      }

      const expOnHand = BigInt(exp.onHandQty);
      const actOnHand = parseInventoryScaledQuantity(actual.onHandQty, {
        allowNegative: true,
        fieldName: 'onHandQty',
      });
      if (!actOnHand.valid || actOnHand.value !== expOnHand) {
        discrepancies.push({
          code: 'ON_HAND_MISMATCH',
          positionKey: exp.positionKey,
          movementId: null,
          expected: exp.onHandQty,
          actual: actual.onHandQty,
          difference: actOnHand.valid ? (actOnHand.value - expOnHand).toString() : null,
          message: `On-hand quantity mismatch for position "${exp.positionKey}".`,
        });
      }
    }

    for (const stored of storedPositions) {
      if (!derivedByKey.has(stored.positionKey)) {
        discrepancies.push({
          code: 'UNEXPECTED_PROJECTION',
          positionKey: stored.positionKey,
          movementId: null,
          expected: null,
          actual: stored.onHandQty,
          difference: null,
          message: `Stored projection "${stored.positionKey}" has no authoritative ledger movements.`,
        });
      }
    }

    let attributedCount = 0;
    let legacyCount = 0;
    let batchCount = 0;
    let nonBatchCount = 0;
    for (const p of derivedPositions) {
      if (p.identity.warehouseScope === 'attributed') attributedCount += 1;
      else legacyCount += 1;
      if (extractIdentityCoords(p.identity).trackingMode === 'batch_tracked') batchCount += 1;
      else nonBatchCount += 1;
    }

    const batchCompleteness: BatchProjectionCompleteness = Object.freeze({
      status:
        unprojectedBatches.length > 0
          ? 'incomplete_missing_projection'
          : derived.sequenceGaps.length > 0 || unprocessedMovementIds.size > 0
            ? 'unverified'
            : 'complete',
      isComplete:
        unprojectedBatches.length === 0 &&
        derived.sequenceGaps.length === 0 &&
        unprocessedMovementIds.size === 0,
      unprojectedCommittedBatches: Object.freeze(unprojectedBatches),
      missingProjectionCount: unprojectedBatches.length,
      orphanedLedgerBatchIds: Object.freeze([]),
    });

    const completeness: WarehouseProductCompletenessResult = Object.freeze({
      tenantId,
      productId,
      status:
        missingPositionKeys.length > 0
          ? 'incomplete_missing_projection'
          : derived.sequenceGaps.length > 0 || unprocessedMovementIds.size > 0
            ? 'unverified'
            : 'complete',
      isComplete:
        missingPositionKeys.length === 0 &&
        derived.sequenceGaps.length === 0 &&
        unprocessedMovementIds.size === 0,
      batchCompleteness,
      missingPositionKeys: Object.freeze(missingPositionKeys),
      unprocessedMovementIds: Object.freeze([...unprocessedMovementIds]),
      sequenceGaps: Object.freeze(derived.sequenceGaps),
      attributedPositionCount: attributedCount,
      legacyPositionCount: legacyCount,
      reason:
        missingPositionKeys.length > 0
          ? `${missingPositionKeys.length} authoritative position(s) lack stored projections.`
          : derived.sequenceGaps.length > 0
            ? `${derived.sequenceGaps.length} ledger sequence gap(s) detected.`
            : unprocessedMovementIds.size > 0
              ? `${unprocessedMovementIds.size} authoritative movement(s) not reflected in stored projections.`
              : null,
    });

    return Object.freeze({
      ok: discrepancies.length === 0,
      isReadOnly: true,
      tenantId,
      productId,
      checkedAt: now,
      attributedPositionCount: attributedCount,
      legacyUnassignedPositionCount: legacyCount,
      batchPositionCount: batchCount,
      nonBatchPositionCount: nonBatchCount,
      authoritativeMovementCount: movements.length,
      authoritativeMaxSequence: derived.maxSequence,
      completeness,
      discrepancies: Object.freeze(discrepancies),
      derivedPositions: Object.freeze(derivedPositions),
      storedPositions: Object.freeze(storedPositions),
    });
  }
}
