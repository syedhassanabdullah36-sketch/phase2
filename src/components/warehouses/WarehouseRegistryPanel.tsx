/**
 * Warehouse Registry Panel (P3.6.8).
 *
 * Consumes ONLY the authorized P3.6.7 endpoints:
 * - GET  /api/warehouses
 * - GET  /api/warehouses/:warehouseId
 * - POST /api/warehouses (Idempotency-Key required; no lifecycle default invented)
 *
 * Strictly excludes deactivation, reactivation, update, and deletion actions.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, Plus, RefreshCw, Search } from 'lucide-react';
import {
  validateCreateWarehouseRequestDto,
  validateWarehouseId,
  type WarehouseRecord,
} from '../../shared/index.ts';
import {
  RequestGuard,
  WarehouseApiError,
  createWarehouse,
  formatWarehouseErrorMessage,
  generateIdempotencyKey,
  getWarehouse,
  isWarehouseAbortedError,
  type WarehouseClientOptions,
} from '../../services/warehouseClient.ts';
import {
  WarehouseInlineError,
  WarehouseNotFoundNotice,
  formatWarehouseLifecycleLabel,
} from './warehouseUiHelpers.tsx';

export interface WarehouseRegistryPanelProps {
  contextKey: string;
  clientOptions?: WarehouseClientOptions;
  warehouses: readonly WarehouseRecord[];
  listLoading: boolean;
  listError: WarehouseApiError | null;
  selectedWarehouseId: string;
  onRefreshList: () => void;
  onSelectWarehouse: (warehouseId: string) => void;
  onInspectInventory: (warehouseId: string) => void;
  onPreviewPlanning: (warehouseId: string) => void;
  onAuthFailure: (err: WarehouseApiError) => void;
}

export function WarehouseRegistryPanel({
  contextKey,
  clientOptions,
  warehouses,
  listLoading,
  listError,
  selectedWarehouseId,
  onRefreshList,
  onSelectWarehouse,
  onInspectInventory,
  onPreviewPlanning,
  onAuthFailure,
}: WarehouseRegistryPanelProps) {
  // Detail lookup state (non-disclosing 404 support)
  const [lookupId, setLookupId] = useState(selectedWarehouseId);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailRecord, setDetailRecord] = useState<WarehouseRecord | null>(null);
  const [detailNotFound, setDetailNotFound] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<{ message: string; code?: string } | null>(null);
  const detailGuardRef = useRef<RequestGuard>(new RequestGuard());

  // Creation form state (strictly { code, nameEn, nameUr? })
  const [codeInput, setCodeInput] = useState('');
  const [nameEnInput, setNameEnInput] = useState('');
  const [nameUrInput, setNameUrInput] = useState('');
  const [createPending, setCreatePending] = useState(false);
  const [createValidationError, setCreateValidationError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<{ message: string; code?: string } | null>(null);
  const [createSuccess, setCreateSuccess] = useState<{
    warehouse: WarehouseRecord;
    replayed: boolean;
  } | null>(null);
  const pendingIdempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    detailGuardRef.current.reset();
    setLookupId('');
    setDetailRecord(null);
    setDetailNotFound(null);
    setDetailError(null);
    setCreateValidationError(null);
    setCreateError(null);
    setCreateSuccess(null);
    pendingIdempotencyKeyRef.current = null;
  }, [contextKey]);

  useEffect(() => {
    if (selectedWarehouseId) {
      setLookupId(selectedWarehouseId);
    }
  }, [selectedWarehouseId]);

  useEffect(() => {
    const guard = detailGuardRef.current;
    return () => guard.reset();
  }, []);

  const loadWarehouseDetail = useCallback(
    async (rawId: string) => {
      const idCheck = validateWarehouseId(rawId, 'warehouseId');
      if (!idCheck.valid) {
        setDetailRecord(null);
        setDetailNotFound(null);
        setDetailError({ message: idCheck.message, code: idCheck.code });
        return;
      }

      const token = detailGuardRef.current.begin();
      setDetailLoading(true);
      setDetailNotFound(null);
      setDetailError(null);
      setDetailRecord(null);

      try {
        const res = await getWarehouse(idCheck.value, {
          ...clientOptions,
          signal: token.signal,
        });
        if (!token.isCurrent()) return;
        setDetailRecord(res.data.warehouse);
        onSelectWarehouse(res.data.warehouse.identity.id);
      } catch (err) {
        if (!token.isCurrent() || isWarehouseAbortedError(err)) return;
        if (err instanceof WarehouseApiError) {
          if (err.statusCode === 401 || err.statusCode === 403) {
            onAuthFailure(err);
            return;
          }
          if (err.statusCode === 404) {
            setDetailNotFound(formatWarehouseErrorMessage(err));
            return;
          }
          setDetailError({
            message: formatWarehouseErrorMessage(err),
            code: err.warehouseCode ?? err.apiCode,
          });
          return;
        }
        setDetailError({ message: formatWarehouseErrorMessage(err) });
      } finally {
        if (token.isCurrent()) {
          setDetailLoading(false);
        }
      }
    },
    [clientOptions, onAuthFailure, onSelectWarehouse],
  );

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setCreateValidationError(null);
    setCreateError(null);
    setCreateSuccess(null);

    const candidateDto = {
      code: codeInput,
      nameEn: nameEnInput,
      ...(nameUrInput.length > 0 ? { nameUr: nameUrInput } : {}),
    };

    const validation = validateCreateWarehouseRequestDto(candidateDto);
    if (!validation.valid) {
      setCreateValidationError(validation.message);
      return;
    }

    const idempotencyKey = pendingIdempotencyKeyRef.current ?? generateIdempotencyKey();
    pendingIdempotencyKeyRef.current = idempotencyKey;
    setCreatePending(true);

    try {
      const res = await createWarehouse(validation.value, idempotencyKey, clientOptions);
      pendingIdempotencyKeyRef.current = null;
      setCreateSuccess({
        warehouse: res.data.warehouse,
        replayed: res.data.replayed,
      });
      setCodeInput('');
      setNameEnInput('');
      setNameUrInput('');
      onRefreshList();
    } catch (err) {
      if (err instanceof WarehouseApiError) {
        if (err.statusCode === 401 || err.statusCode === 403) {
          pendingIdempotencyKeyRef.current = null;
          onAuthFailure(err);
          return;
        }
        if (err.statusCode === 400 || err.statusCode === 501 || err.statusCode === 409) {
          // Definitive rejection / conflict: clear key on 409 so a corrected payload gets a new key.
          if (err.statusCode === 409) {
            pendingIdempotencyKeyRef.current = null;
          }
          setCreateError({
            message: formatWarehouseErrorMessage(err),
            code: err.warehouseCode ?? err.apiCode,
          });
          return;
        }
        // Unknown outcome (network/abort/5xx): retain idempotency key for safe manual retry.
        setCreateError({
          message: `${formatWarehouseErrorMessage(err)} Creation outcome may be unknown — retrying with the same inputs preserves the Idempotency-Key.`,
          code: err.warehouseCode ?? err.apiCode,
        });
        return;
      }
      setCreateError({ message: formatWarehouseErrorMessage(err) });
    } finally {
      setCreatePending(false);
    }
  }

  return (
    <div className="space-y-8">
      {/* Accessible Warehouses Table */}
      <section aria-labelledby="warehouse-list-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 id="warehouse-list-heading" className="text-base font-semibold text-slate-900">
              Accessible Warehouses
            </h2>
            <p className="text-xs text-slate-600">
              Server-authorized list scoped strictly to the verified principal and tenant.
            </p>
          </div>
          <button
            type="button"
            disabled={listLoading}
            onClick={onRefreshList}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${listLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh List</span>
          </button>
        </div>

        {listError && listError.statusCode !== 401 && listError.statusCode !== 403 && (
          <WarehouseInlineError
            message={formatWarehouseErrorMessage(listError)}
            code={listError.warehouseCode ?? listError.apiCode}
          />
        )}

        {listLoading && (
          <p role="status" className="text-xs text-slate-600 py-6 border border-slate-200 rounded-md bg-white text-center">
            Loading accessible warehouses…
          </p>
        )}

        {!listLoading && !listError && warehouses.length === 0 && (
          <div className="border border-slate-200 bg-white rounded-md p-6 text-center space-y-1">
            <p className="text-sm font-medium text-slate-900">No accessible warehouses returned</p>
            <p className="text-xs text-slate-600">
              Either no warehouses exist in the authenticated tenant yet, or none are granted to
              this session by server-side authorization.
            </p>
          </div>
        )}

        {!listLoading && warehouses.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 rounded-md bg-white">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider text-[11px]">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">Code</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Name (EN / UR)</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Warehouse ID</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Version</th>
                  <th scope="col" className="px-4 py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {warehouses.map((wh) => {
                  const isSelected = wh.identity.id === selectedWarehouseId;
                  return (
                    <tr
                      key={wh.identity.id}
                      className={isSelected ? 'bg-slate-50/90' : 'hover:bg-slate-50/60'}
                    >
                      <td className="px-4 py-3 font-mono text-slate-900 whitespace-nowrap" dir="ltr">
                        {wh.identity.code}
                      </td>
                      <td className="px-4 py-3 text-slate-900">
                        <div className="font-medium">{wh.identity.nameEn}</div>
                        {wh.identity.nameUr && (
                          <div className="text-slate-600 text-[11px]" dir="rtl">
                            {wh.identity.nameUr}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600 whitespace-nowrap" dir="ltr">
                        {wh.identity.id}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap font-medium text-slate-800">
                        {formatWarehouseLifecycleLabel(wh.lifecycle.status)}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 whitespace-nowrap" dir="ltr">
                        v{wh.lifecycle.version}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void loadWarehouseDetail(wh.identity.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                          >
                            <Eye className="w-3 h-3" aria-hidden="true" />
                            <span>Details</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onInspectInventory(wh.identity.id)}
                            className="px-2.5 py-1 text-[11px] font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                          >
                            Inventory
                          </button>
                          <button
                            type="button"
                            onClick={() => onPreviewPlanning(wh.identity.id)}
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-slate-900 hover:bg-slate-800 rounded transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                          >
                            Plan
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Warehouse Detail Retrieval */}
      <section
        aria-labelledby="warehouse-detail-heading"
        className="border border-slate-200 bg-white rounded-md p-5 space-y-4"
      >
        <div className="space-y-0.5">
          <h2 id="warehouse-detail-heading" className="text-sm font-semibold text-slate-900">
            Warehouse Details Lookup
          </h2>
          <p className="text-xs text-slate-600">
            Retrieves a single warehouse by scoped identity. Unauthorized, cross-tenant, and
            nonexistent IDs return the same non-disclosing HTTP 404 response.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadWarehouseDetail(lookupId);
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <div className="flex-1 min-w-[220px] space-y-1">
            <label
              htmlFor="warehouse-lookup-id"
              className="block text-xs font-medium text-slate-700"
            >
              Warehouse ID
            </label>
            <input
              id="warehouse-lookup-id"
              type="text"
              dir="ltr"
              value={lookupId}
              onChange={(e) => setLookupId(e.target.value)}
              placeholder="e.g. wh-..."
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={detailLoading}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{detailLoading ? 'Fetching…' : 'Retrieve Details'}</span>
          </button>
        </form>

        {detailNotFound && <WarehouseNotFoundNotice detail={detailNotFound} />}
        {detailError && <WarehouseInlineError message={detailError.message} code={detailError.code} />}

        {detailRecord && (
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 border-t border-slate-200 pt-4 text-xs">
            <div>
              <dt className="text-slate-500">Warehouse ID</dt>
              <dd className="font-mono text-slate-900 mt-0.5 break-all" dir="ltr">
                {detailRecord.identity.id}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Code (Verbatim)</dt>
              <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                {detailRecord.identity.code}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Lifecycle Status</dt>
              <dd className="font-medium text-slate-900 mt-0.5">
                {formatWarehouseLifecycleLabel(detailRecord.lifecycle.status)} · v
                {detailRecord.lifecycle.version}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Name (English)</dt>
              <dd className="text-slate-900 mt-0.5">{detailRecord.identity.nameEn}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Name (Urdu)</dt>
              <dd className="text-slate-900 mt-0.5" dir={detailRecord.identity.nameUr ? 'rtl' : 'ltr'}>
                {detailRecord.identity.nameUr ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Updated</dt>
              <dd className="font-mono text-[11px] text-slate-700 mt-0.5" dir="ltr">
                {detailRecord.lifecycle.updatedAt} · {detailRecord.lifecycle.updatedBy}
              </dd>
            </div>
            {detailRecord.lifecycle.statusReason && (
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="text-slate-500">Status Reason</dt>
                <dd className="text-slate-800 mt-0.5">{detailRecord.lifecycle.statusReason}</dd>
              </div>
            )}
          </dl>
        )}
      </section>

      {/* Warehouse Creation Form */}
      <section
        aria-labelledby="warehouse-create-heading"
        className="border border-slate-200 bg-white rounded-md p-5 space-y-4"
      >
        <div className="space-y-0.5">
          <h2 id="warehouse-create-heading" className="text-sm font-semibold text-slate-900">
            Create Warehouse
          </h2>
          <p className="text-xs text-slate-600">
            Submits only code, English name, and optional Urdu name. Warehouse ID, tenant scope,
            initial lifecycle status, and timestamps are strictly server-controlled.
          </p>
        </div>

        <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1">
              <label
                htmlFor="warehouse-create-code"
                className="block text-xs font-medium text-slate-700"
              >
                Warehouse Code <span className="text-red-600">*</span>
              </label>
              <input
                id="warehouse-create-code"
                type="text"
                dir="ltr"
                required
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder="e.g. WH-LHR-01"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="warehouse-create-name-en"
                className="block text-xs font-medium text-slate-700"
              >
                Name (English) <span className="text-red-600">*</span>
              </label>
              <input
                id="warehouse-create-name-en"
                type="text"
                dir="ltr"
                required
                value={nameEnInput}
                onChange={(e) => setNameEnInput(e.target.value)}
                placeholder="Lahore Main Warehouse"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="warehouse-create-name-ur"
                className="block text-xs font-medium text-slate-700"
              >
                Name (Urdu, optional)
              </label>
              <input
                id="warehouse-create-name-ur"
                type="text"
                dir="rtl"
                value={nameUrInput}
                onChange={(e) => setNameUrInput(e.target.value)}
                placeholder="لاہور مرکزی گودام"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
              />
            </div>
          </div>

          {createValidationError && <WarehouseInlineError message={createValidationError} code="WAREHOUSE_VALIDATION_ERROR" />}
          {createError && <WarehouseInlineError message={createError.message} code={createError.code} />}

          {createSuccess && (
            <div
              role="status"
              aria-live="polite"
              className="border border-emerald-200 bg-emerald-50/70 rounded-md px-4 py-3 text-xs text-emerald-950 space-y-0.5"
            >
              <p className="font-semibold">
                {createSuccess.replayed
                  ? 'Warehouse creation replayed idempotently'
                  : 'Warehouse created'}
              </p>
              <p className="font-mono text-[11px]" dir="ltr">
                {createSuccess.warehouse.identity.code} · {createSuccess.warehouse.identity.id} ·
                status: {createSuccess.warehouse.lifecycle.status}
              </p>
            </div>
          )}

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={createPending}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{createPending ? 'Creating…' : 'Create Warehouse'}</span>
            </button>
            <span className="text-[11px] text-slate-500">
              No client-side tenant ID, warehouse ID, or lifecycle status is sent.
            </span>
          </div>
        </form>
      </section>
    </div>
  );
}
