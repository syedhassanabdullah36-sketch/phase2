/**
 * Inventory Movement Posting panel (P3.3.6).
 *
 * Supported operations ONLY:
 * - Receipt (`POST /api/inventory/receipts`)
 * - Issue (`POST /api/inventory/issues`, locked to `available` bucket)
 * - Adjustment (`POST /api/inventory/adjustments`, explicit `direction`, required `reason`)
 * - Opening Stock (`POST /api/inventory/opening-stock`, policy-gated; server
 *   default returns 409 PRODUCT_NOT_ELIGIBLE when allowlist is empty)
 *
 * Explicitly EXCLUDES `AvailabilityTransfer` posting and projection repair UI.
 *
 * Precision & mutation-safety guarantees:
 * - Quantities parsed strictly from positive decimal strings (max 3 dp) into
 *   exact BigInt scaled integer strings (QUANTITY_SCALE = 1000). Zero floats.
 * - Never auto-retries mutations. Stable Idempotency-Key retained across
 *   explicit retries of the identical draft and rotated when draft changes or
 *   after a successful commit.
 * - Disables submit while request is in flight (double-submit guard).
 * - Displays ledger commit status and `projectionSync` outcome separately so
 *   partial projection failure visibly warns the user instead of claiming full sync.
 */

import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  InventoryReferenceType,
  StockBucket,
  StockMovementDirection,
} from '../../shared/index.ts';
import {
  InventoryApiError,
  classifyCommittedMutation,
  classifyMutationFailure,
  formatInventoryErrorMessage,
  formatScaledInventoryQuantity,
  generateIdempotencyKey,
  parsePositiveDecimalToScaledString,
  postInventoryAdjustment,
  postInventoryIssue,
  postInventoryOpeningStock,
  postInventoryReceipt,
  validateDraftBatchAllocationsSum,
  type BatchLegAllocationDto,
  type InventoryClientOptions,
  type InventoryMutationResult,
  type MutationLifecycleState,
} from '../../services/inventoryClient.ts';
import {
  BatchProjectionSyncNotice,
  MutationOutcomeBanner,
  ProjectionSyncNotice,
} from './inventoryUiHelpers.tsx';

export type PostingMode = 'receipt' | 'issue' | 'adjustment' | 'opening_stock';

interface DraftBatchAllocation {
  readonly id: number;
  batchId: string;
  quantityDecimal: string;
}

interface DraftLine {
  readonly id: number;
  productId: string;
  baseUnitId: string;
  quantityDecimal: string;
  bucket: StockBucket;
  direction: StockMovementDirection;
  batchAllocations: DraftBatchAllocation[];
}

export interface InventoryPostingPanelProps {
  contextKey: string;
  clientOptions?: InventoryClientOptions;
  onAuthFailure: (err: InventoryApiError) => void;
  onMutationCommitted: (result: InventoryMutationResult) => void;
}

const MODE_LABELS: ReadonlyArray<{ readonly id: PostingMode; readonly label: string }> = [
  { id: 'receipt', label: 'Receipt' },
  { id: 'issue', label: 'Issue' },
  { id: 'adjustment', label: 'Adjustment' },
  { id: 'opening_stock', label: 'Opening Stock' },
];

function createEmptyLine(id: number): DraftLine {
  return {
    id,
    productId: '',
    baseUnitId: '',
    quantityDecimal: '',
    bucket: StockBucket.Available,
    direction: StockMovementDirection.In,
    batchAllocations: [],
  };
}

export function InventoryPostingPanel({
  contextKey,
  clientOptions,
  onAuthFailure,
  onMutationCommitted,
}: InventoryPostingPanelProps) {
  const [mode, setMode] = useState<PostingMode>('receipt');
  const [referenceType, setReferenceType] = useState<InventoryReferenceType>(
    InventoryReferenceType.Grn,
  );
  const [referenceId, setReferenceId] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([createEmptyLine(1)]);
  const [nextLineId, setNextLineId] = useState(2);
  const [nextAllocId, setNextAllocId] = useState(1);

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<{
    state: MutationLifecycleState;
    detail?: string;
    code?: string;
  }>({ state: 'not_submitted' });
  const [lastResult, setLastResult] = useState<InventoryMutationResult | null>(null);
  const inFlightRef = useRef(false);

  // Purge drafts and rotate idempotency key on tenant/auth context switch.
  useEffect(() => {
    inFlightRef.current = false;
    setLines([createEmptyLine(1)]);
    setNextLineId(2);
    setNextAllocId(1);
    setReferenceId('');
    setReason('');
    setOutcome({ state: 'not_submitted' });
    setLastResult(null);
    setIdempotencyKey(generateIdempotencyKey());
  }, [contextKey]);

  function markDraftChanged() {
    if (outcome.state !== 'outcome_unknown') {
      setOutcome({ state: 'not_submitted' });
      setIdempotencyKey(generateIdempotencyKey());
    }
  }

  function handleModeChange(nextMode: PostingMode) {
    setMode(nextMode);
    if (nextMode === 'receipt') setReferenceType(InventoryReferenceType.Grn);
    if (nextMode === 'issue') setReferenceType(InventoryReferenceType.Order);
    if (nextMode === 'adjustment') setReferenceType(InventoryReferenceType.Count);
    if (nextMode === 'opening_stock') setReferenceType(InventoryReferenceType.Opening);
    setLastResult(null);
    markDraftChanged();
  }

  function updateLine(lineId: number, patch: Partial<Omit<DraftLine, 'id' | 'batchAllocations'>>) {
    setLines((prev) => prev.map((line) => (line.id === lineId ? { ...line, ...patch } : line)));
    markDraftChanged();
  }

  function addLine() {
    setLines((prev) => [...prev, createEmptyLine(nextLineId)]);
    setNextLineId((n) => n + 1);
    markDraftChanged();
  }

  function removeLine(lineId: number) {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((l) => l.id !== lineId)));
    markDraftChanged();
  }

  function addBatchAllocation(lineId: number) {
    const newId = nextAllocId;
    setNextAllocId((n) => n + 1);
    setLines((prev) =>
      prev.map((line) =>
        line.id === lineId
          ? {
              ...line,
              batchAllocations: [
                ...line.batchAllocations,
                { id: newId, batchId: '', quantityDecimal: '' },
              ],
            }
          : line,
      ),
    );
    markDraftChanged();
  }

  function updateBatchAllocation(
    lineId: number,
    allocId: number,
    patch: Partial<Omit<DraftBatchAllocation, 'id'>>,
  ) {
    setLines((prev) =>
      prev.map((line) =>
        line.id === lineId
          ? {
              ...line,
              batchAllocations: line.batchAllocations.map((a) =>
                a.id === allocId ? { ...a, ...patch } : a,
              ),
            }
          : line,
      ),
    );
    markDraftChanged();
  }

  function removeBatchAllocation(lineId: number, allocId: number) {
    setLines((prev) =>
      prev.map((line) =>
        line.id === lineId
          ? {
              ...line,
              batchAllocations: line.batchAllocations.filter((a) => a.id !== allocId),
            }
          : line,
      ),
    );
    markDraftChanged();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting || inFlightRef.current) return;

    const reasonRequired = mode === 'adjustment' || mode === 'opening_stock';
    if (reasonRequired && reason.trim().length === 0) {
      setOutcome({
        state: 'rejected_before_commit',
        detail:
          mode === 'opening_stock'
            ? 'A reason is required for opening stock postings.'
            : 'A reason is required for stock adjustments.',
      });
      return;
    }

    const validatedLines: Array<{
      productId: string;
      baseUnitId: string;
      quantity: string;
      bucket: StockBucket;
      direction: StockMovementDirection;
      batchAllocations?: readonly BatchLegAllocationDto[];
    }> = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const lineNum = i + 1;
      if (line.productId.trim().length === 0) {
        setOutcome({
          state: 'rejected_before_commit',
          detail: `Line ${lineNum}: Product ID is required.`,
        });
        return;
      }
      if (line.baseUnitId.trim().length === 0) {
        setOutcome({
          state: 'rejected_before_commit',
          detail: `Line ${lineNum}: Base Unit ID is required.`,
        });
        return;
      }
      const parsed = parsePositiveDecimalToScaledString(line.quantityDecimal);
      if (!parsed.valid) {
        setOutcome({
          state: 'rejected_before_commit',
          detail: `Line ${lineNum}: ${parsed.message}`,
        });
        return;
      }

      let validatedBatchAllocations: BatchLegAllocationDto[] | undefined;
      if (line.batchAllocations.length > 0) {
        validatedBatchAllocations = [];
        for (let j = 0; j < line.batchAllocations.length; j += 1) {
          const alloc = line.batchAllocations[j];
          const allocNum = j + 1;
          if (alloc.batchId.trim().length === 0) {
            setOutcome({
              state: 'rejected_before_commit',
              detail: `Line ${lineNum}, Batch ${allocNum}: Batch ID is required.`,
            });
            return;
          }
          const allocQty = parsePositiveDecimalToScaledString(alloc.quantityDecimal);
          if (!allocQty.valid) {
            setOutcome({
              state: 'rejected_before_commit',
              detail: `Line ${lineNum}, Batch ${allocNum}: ${allocQty.message}`,
            });
            return;
          }
          validatedBatchAllocations.push({
            batchId: alloc.batchId.trim(),
            quantity: allocQty.scaled,
          });
        }
        const sumCheck = validateDraftBatchAllocationsSum(
          parsed.scaled,
          validatedBatchAllocations.map((a) => a.quantity),
        );
        if (!sumCheck.valid) {
          setOutcome({
            state: 'rejected_before_commit',
            detail: `Line ${lineNum}: ${sumCheck.message}`,
          });
          return;
        }
      }

      validatedLines.push({
        productId: line.productId.trim(),
        baseUnitId: line.baseUnitId.trim(),
        quantity: parsed.scaled,
        bucket: mode === 'issue' ? StockBucket.Available : line.bucket,
        direction: line.direction,
        ...(validatedBatchAllocations !== undefined
          ? { batchAllocations: validatedBatchAllocations }
          : {}),
      });
    }

    inFlightRef.current = true;
    setLastResult(null);
    setSubmitting(true);
    setOutcome({
      state: 'pending',
      detail: 'Sending stock movement transaction to server…',
    });

    try {
      const trimmedRef = referenceId.trim();
      const trimmedReason = reason.trim();

      let responseData: InventoryMutationResult;
      if (mode === 'receipt') {
        const res = await postInventoryReceipt(
          {
            referenceType,
            ...(trimmedRef ? { referenceId: trimmedRef } : {}),
            ...(trimmedReason ? { reason: trimmedReason } : {}),
            lines: validatedLines.map(
              ({ productId, baseUnitId, quantity, bucket, batchAllocations }) => ({
                productId,
                baseUnitId,
                quantity,
                bucket,
                ...(batchAllocations !== undefined ? { batchAllocations } : {}),
              }),
            ),
          },
          idempotencyKey,
          clientOptions,
        );
        responseData = res.data;
      } else if (mode === 'issue') {
        const res = await postInventoryIssue(
          {
            referenceType,
            ...(trimmedRef ? { referenceId: trimmedRef } : {}),
            ...(trimmedReason ? { reason: trimmedReason } : {}),
            lines: validatedLines.map(
              ({ productId, baseUnitId, quantity, batchAllocations }) => ({
                productId,
                baseUnitId,
                quantity,
                bucket: StockBucket.Available,
                ...(batchAllocations !== undefined ? { batchAllocations } : {}),
              }),
            ),
          },
          idempotencyKey,
          clientOptions,
        );
        responseData = res.data;
      } else if (mode === 'adjustment') {
        const res = await postInventoryAdjustment(
          {
            referenceType,
            ...(trimmedRef ? { referenceId: trimmedRef } : {}),
            reason: trimmedReason,
            lines: validatedLines.map(
              ({ productId, baseUnitId, quantity, bucket, direction, batchAllocations }) => ({
                productId,
                baseUnitId,
                quantity,
                bucket,
                direction,
                ...(batchAllocations !== undefined ? { batchAllocations } : {}),
              }),
            ),
          },
          idempotencyKey,
          clientOptions,
        );
        responseData = res.data;
      } else {
        const res = await postInventoryOpeningStock(
          {
            ...(trimmedRef ? { referenceId: trimmedRef } : {}),
            reason: trimmedReason,
            lines: validatedLines.map(
              ({ productId, baseUnitId, quantity, bucket, batchAllocations }) => ({
                productId,
                baseUnitId,
                quantity,
                bucket,
                ...(batchAllocations !== undefined ? { batchAllocations } : {}),
              }),
            ),
          },
          idempotencyKey,
          clientOptions,
        );
        responseData = res.data;
      }

      const classified = classifyCommittedMutation(responseData);
      setLastResult(responseData);
      setOutcome({
        state: classified.state,
        detail: classified.summary,
      });
      setIdempotencyKey(generateIdempotencyKey());
      onMutationCommitted(responseData);
    } catch (err) {
      if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
        setOutcome({
          state: 'rejected_before_commit',
          detail: formatInventoryErrorMessage(err),
          code: err.inventoryCode ?? err.apiCode,
        });
        onAuthFailure(err);
        return;
      }
      const classified = classifyMutationFailure(err);
      // Retain idempotencyKey on uncertain outcomes or safe retries of the identical payload.
      setOutcome({
        state: classified.state,
        detail: classified.summary,
        code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
      });
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Post inventory movements"
      className="border border-slate-200 bg-white rounded-lg p-5 space-y-5"
    >
      <div className="space-y-3 border-b border-slate-200 pb-4">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-slate-900">Post Stock Movement</h2>
          <p className="text-xs text-slate-600">
            All quantities are strictly positive decimals (up to 3 decimal places, serialized to
            exact BigInt scaled integers at <span className="font-mono">QUANTITY_SCALE = 1000</span>
            ). Availability transfer posting is intentionally unavailable.
          </p>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Movement transaction type">
          {MODE_LABELS.map((item) => {
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleModeChange(item.id)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {mode === 'opening_stock' && (
        <div className="border border-amber-200 bg-amber-50/70 rounded-md px-4 py-3 text-xs text-amber-950">
          <strong className="font-semibold">Policy-Gated Operation:</strong> Opening stock is
          controlled by the server&apos;s lifecycle eligibility policy. Under the default fail-closed
          host configuration (<span className="font-mono">openingStockEligibleStatuses = []</span>),
          submissions are rejected with <span className="font-mono">HTTP 409 PRODUCT_NOT_ELIGIBLE</span>.
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {mode !== 'opening_stock' && (
            <div className="space-y-1">
              <label htmlFor="inv-post-ref-type" className="block text-xs font-medium text-slate-700">
                Reference Type
              </label>
              <select
                id="inv-post-ref-type"
                value={referenceType}
                disabled={submitting}
                onChange={(e) => {
                  setReferenceType(e.target.value as InventoryReferenceType);
                  markDraftChanged();
                }}
                className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              >
                <option value={InventoryReferenceType.Grn}>GRN</option>
                <option value={InventoryReferenceType.Order}>Order</option>
                <option value={InventoryReferenceType.Return}>Return</option>
                <option value={InventoryReferenceType.Count}>Stock Count</option>
                <option value={InventoryReferenceType.Manual}>Manual</option>
              </select>
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="inv-post-ref-id" className="block text-xs font-medium text-slate-700">
              Reference ID (optional)
            </label>
            <input
              id="inv-post-ref-id"
              type="text"
              value={referenceId}
              disabled={submitting}
              onChange={(e) => {
                setReferenceId(e.target.value);
                markDraftChanged();
              }}
              placeholder="e.g. grn-2026-001"
              className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>

          <div className={mode === 'opening_stock' ? 'md:col-span-2 space-y-1' : 'space-y-1'}>
            <label htmlFor="inv-post-reason" className="block text-xs font-medium text-slate-700">
              Reason {mode === 'adjustment' || mode === 'opening_stock' ? '(required)' : '(optional)'}
            </label>
            <input
              id="inv-post-reason"
              type="text"
              value={reason}
              disabled={submitting}
              onChange={(e) => {
                setReason(e.target.value);
                markDraftChanged();
              }}
              placeholder={
                mode === 'adjustment'
                  ? 'e.g. Physical cycle count variance'
                  : mode === 'opening_stock'
                    ? 'e.g. Initial go-live stock balance'
                    : 'Optional posting note'
              }
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>
        </div>

        {/* Movement Lines */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-900">
              Movement Lines ({lines.length})
            </h3>
            <button
              type="button"
              disabled={submitting}
              onClick={addLine}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Add Line</span>
            </button>
          </div>

          <div className="space-y-3">
            {lines.map((line, index) => (
              <div
                key={line.id}
                className="border border-slate-200 bg-slate-50/50 rounded-md p-3.5 space-y-3"
              >
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-3 space-y-1">
                    <label
                      htmlFor={`inv-line-product-${line.id}`}
                      className="block text-[11px] font-medium text-slate-700"
                    >
                      Line {index + 1} · Product ID
                    </label>
                    <input
                      id={`inv-line-product-${line.id}`}
                      type="text"
                      dir="ltr"
                      value={line.productId}
                      disabled={submitting}
                      onChange={(e) => updateLine(line.id, { productId: e.target.value })}
                      placeholder="e.g. prod-001"
                      className="w-full px-2.5 py-1.5 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                    />
                  </div>

                  <div className="md:col-span-2 space-y-1">
                    <label
                      htmlFor={`inv-line-unit-${line.id}`}
                      className="block text-[11px] font-medium text-slate-700"
                    >
                      Base Unit ID
                    </label>
                    <input
                      id={`inv-line-unit-${line.id}`}
                      type="text"
                      dir="ltr"
                      value={line.baseUnitId}
                      disabled={submitting}
                      onChange={(e) => updateLine(line.id, { baseUnitId: e.target.value })}
                      placeholder="e.g. unit-ea"
                      className="w-full px-2.5 py-1.5 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                    />
                  </div>

                  <div className="md:col-span-2 space-y-1">
                    <label
                      htmlFor={`inv-line-qty-${line.id}`}
                      className="block text-[11px] font-medium text-slate-700"
                    >
                      Quantity (max 3 dp)
                    </label>
                    <input
                      id={`inv-line-qty-${line.id}`}
                      type="text"
                      inputMode="decimal"
                      dir="ltr"
                      value={line.quantityDecimal}
                      disabled={submitting}
                      onChange={(e) => updateLine(line.id, { quantityDecimal: e.target.value })}
                      placeholder="e.g. 10.500"
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                    />
                  </div>

                  {mode === 'adjustment' && (
                    <div className="md:col-span-2 space-y-1">
                      <label
                        htmlFor={`inv-line-dir-${line.id}`}
                        className="block text-[11px] font-medium text-slate-700"
                      >
                        Direction
                      </label>
                      <select
                        id={`inv-line-dir-${line.id}`}
                        value={line.direction}
                        disabled={submitting}
                        onChange={(e) =>
                          updateLine(line.id, {
                            direction: e.target.value as StockMovementDirection,
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                      >
                        <option value={StockMovementDirection.In}>IN (increase)</option>
                        <option value={StockMovementDirection.Out}>OUT (decrease)</option>
                      </select>
                    </div>
                  )}

                  <div className={mode === 'adjustment' ? 'md:col-span-2 space-y-1' : 'md:col-span-4 space-y-1'}>
                    <label
                      htmlFor={`inv-line-bucket-${line.id}`}
                      className="block text-[11px] font-medium text-slate-700"
                    >
                      Stock Bucket
                    </label>
                    {mode === 'issue' ? (
                      <input
                        id={`inv-line-bucket-${line.id}`}
                        type="text"
                        value="Available (required for issue)"
                        disabled
                        className="w-full px-2.5 py-1.5 text-xs text-slate-500 bg-slate-100 border border-slate-200 rounded-md"
                      />
                    ) : (
                      <select
                        id={`inv-line-bucket-${line.id}`}
                        value={line.bucket}
                        disabled={submitting}
                        onChange={(e) =>
                          updateLine(line.id, { bucket: e.target.value as StockBucket })
                        }
                        className="w-full px-2.5 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                      >
                        <option value={StockBucket.Available}>Available</option>
                        <option value={StockBucket.Unavailable}>Unavailable</option>
                      </select>
                    )}
                  </div>

                  <div className="md:col-span-1 flex justify-end">
                    <button
                      type="button"
                      disabled={submitting || lines.length <= 1}
                      onClick={() => removeLine(line.id)}
                      aria-label={`Remove line ${index + 1}`}
                      className="p-2 text-slate-500 hover:text-red-700 disabled:opacity-30 cursor-pointer rounded"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Optional explicit batch allocations (omitted from payload when empty) */}
                <div className="border-t border-slate-200/80 pt-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-600">
                      Batch Allocations (optional · omitted for unbatched P3.3 posting · never auto-generated)
                    </span>
                    <button
                      type="button"
                      disabled={submitting || line.batchAllocations.length >= 100}
                      onClick={() => addBatchAllocation(line.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="w-3 h-3" aria-hidden="true" />
                      <span>Add Batch Allocation</span>
                    </button>
                  </div>

                  {line.batchAllocations.length > 0 && (
                    <div className="space-y-2">
                      {line.batchAllocations.map((alloc, allocIdx) => (
                        <div
                          key={alloc.id}
                          className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end pl-3 border-l-2 border-slate-300"
                        >
                          <div className="md:col-span-6 space-y-1">
                            <label
                              htmlFor={`inv-line-${line.id}-alloc-batch-${alloc.id}`}
                              className="block text-[11px] font-medium text-slate-600"
                            >
                              Batch Allocation {allocIdx + 1} · Batch ID
                            </label>
                            <input
                              id={`inv-line-${line.id}-alloc-batch-${alloc.id}`}
                              type="text"
                              dir="ltr"
                              value={alloc.batchId}
                              disabled={submitting}
                              onChange={(e) =>
                                updateBatchAllocation(line.id, alloc.id, { batchId: e.target.value })
                              }
                              placeholder="e.g. bat-001"
                              className="w-full px-2.5 py-1.5 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                            />
                          </div>
                          <div className="md:col-span-5 space-y-1">
                            <label
                              htmlFor={`inv-line-${line.id}-alloc-qty-${alloc.id}`}
                              className="block text-[11px] font-medium text-slate-600"
                            >
                              Allocation Quantity (max 3 dp)
                            </label>
                            <input
                              id={`inv-line-${line.id}-alloc-qty-${alloc.id}`}
                              type="text"
                              inputMode="decimal"
                              dir="ltr"
                              value={alloc.quantityDecimal}
                              disabled={submitting}
                              onChange={(e) =>
                                updateBatchAllocation(line.id, alloc.id, {
                                  quantityDecimal: e.target.value,
                                })
                              }
                              placeholder="e.g. 5.000"
                              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                            />
                          </div>
                          <div className="md:col-span-1 flex justify-end">
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => removeBatchAllocation(line.id, alloc.id)}
                              aria-label={`Remove batch allocation ${allocIdx + 1} from line ${index + 1}`}
                              className="p-1.5 text-slate-500 hover:text-red-700 disabled:opacity-30 cursor-pointer rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <p className="text-[11px] font-mono text-slate-500" dir="ltr">
          Idempotency-Key (retained across identical retries &amp; unknown outcomes): {idempotencyKey}
        </p>

        <MutationOutcomeBanner
          state={outcome.state}
          detail={outcome.detail}
          code={outcome.code}
        />

        {lastResult && (
          <div className="space-y-2">
            <div
              role="status"
              aria-live="polite"
              className="border border-emerald-200 bg-emerald-50/70 rounded-md px-4 py-3 text-xs text-emerald-950 space-y-1"
            >
              <p className="font-semibold">
                {lastResult.replayed
                  ? 'Idempotent replay — existing posted transaction returned'
                  : 'Ledger transaction posted successfully'}
              </p>
              <p className="font-mono" dir="ltr">
                Transaction ID: {lastResult.transaction.id} · Posting ID:{' '}
                {lastResult.transaction.postingId} · Movements: {lastResult.movements.length}
                {lastResult.batchLegs && lastResult.batchLegs.length > 0
                  ? ` · Batch Legs: ${lastResult.batchLegs.length}`
                  : ''}
              </p>
              {lastResult.batchLegs && lastResult.batchLegs.length > 0 && (
                <p className="font-mono text-[11px] text-emerald-900" dir="ltr">
                  Committed Allocations:{' '}
                  {lastResult.batchLegs
                    .map((l) => `${l.batchId} (${formatScaledInventoryQuantity(l.quantity)})`)
                    .join(' · ')}
                </p>
              )}
              {lastResult.eventPublishError && (
                <p className="text-amber-900">
                  Note: post-commit in-process event publication reported an error:{' '}
                  {lastResult.eventPublishError}
                </p>
              )}
            </div>
            <ProjectionSyncNotice projectionSync={lastResult.projectionSync} />
            {lastResult.batchProjectionSync && (
              <BatchProjectionSyncNotice batchProjectionSync={lastResult.batchProjectionSync} />
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={submitting}
            className="px-5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
          >
            {submitting
              ? 'Posting…'
              : `Post ${MODE_LABELS.find((m) => m.id === mode)?.label ?? 'Movement'}`}
          </button>
          {outcome.state === 'outcome_unknown' && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setOutcome({ state: 'not_submitted' });
                setIdempotencyKey(generateIdempotencyKey());
              }}
              className="px-4 py-2 text-xs font-medium text-amber-950 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-md transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              I Verified Ledger — Start New Operation
            </button>
          )}
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setLines([createEmptyLine(1)]);
              setNextLineId(2);
              setNextAllocId(1);
              setReferenceId('');
              setReason('');
              setLastResult(null);
              setOutcome({ state: 'not_submitted' });
              setIdempotencyKey(generateIdempotencyKey());
            }}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            Reset Form
          </button>
        </div>
      </form>
    </section>
  );
}
