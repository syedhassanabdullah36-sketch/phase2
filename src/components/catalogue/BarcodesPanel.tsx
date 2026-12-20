import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Barcode, Plus, Search } from 'lucide-react';
import {
  ApiErrorCode,
  BarcodeSymbology,
  TaxonomyLifecycleStatus,
  type BarcodeLookupResult,
  type ProductBarcodeRecord,
  type TaxonomyHistoryEntry,
} from '../../shared/index.ts';
import {
  createBarcode,
  deactivateBarcode,
  formatTaxonomyErrorMessage,
  generateIdempotencyKey,
  getBarcode,
  getBarcodeHistory,
  isAbortedError,
  listBarcodes,
  lookupBarcode,
  reactivateBarcode,
  RequestGuard,
  TaxonomyApiError,
  updateBarcode,
  type TaxonomyClientOptions,
} from '../../services/taxonomyClient.ts';
import {
  formatRationalDisplay,
  formatSymbologyLabel,
  formatTaxonomyLifecycleLabel,
  getSymbologyHint,
  getTaxonomyLifecycleClass,
  InlineConfirmPanel,
  TaxonomyAuthBlockedBanner,
  TaxonomyFeedbackBanner,
  TaxonomyHistorySection,
  UnsavedChangesBanner,
  validateStrictBarcodeInput,
} from './taxonomyUiHelpers.tsx';

type BarcodeMode = 'list' | 'create' | 'detail';

export interface BarcodesPanelProps {
  readonly contextKey: string;
  readonly clientOptions?: TaxonomyClientOptions;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

function isBarcodeLookupResult(
  value: BarcodeLookupResult | ProductBarcodeRecord,
): value is BarcodeLookupResult {
  return 'barcode' in value && 'packaging' in value;
}

export function BarcodesPanel({
  contextKey,
  clientOptions,
  onDirtyChange,
}: BarcodesPanelProps) {
  const guardRef = useRef(new RequestGuard());
  const lookupGuardRef = useRef(new RequestGuard());
  const historyGuardRef = useRef(new RequestGuard());

  const [mode, setMode] = useState<BarcodeMode>('list');
  const [items, setItems] = useState<readonly ProductBarcodeRecord[]>([]);
  const [total, setTotal] = useState(0);

  const [search, setSearch] = useState('');
  const [symbologyFilter, setSymbologyFilter] = useState<BarcodeSymbology | ''>('');
  const [lifecycleFilter, setLifecycleFilter] = useState<TaxonomyLifecycleStatus | ''>('');

  // Strict lookup bar state
  const [lookupSymbology, setLookupSymbology] = useState<BarcodeSymbology>(BarcodeSymbology.Ean13);
  const [lookupValue, setLookupValue] = useState('');
  const [lookupIncludeInactive, setLookupIncludeInactive] = useState(false);
  const [lookupResult, setLookupResult] = useState<BarcodeLookupResult | ProductBarcodeRecord | null>(
    null,
  );
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);

  const [loading, setLoading] = useState(true);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [versionConflict, setVersionConflict] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [selected, setSelected] = useState<ProductBarcodeRecord | null>(null);
  const [pendingBackPrompt, setPendingBackPrompt] = useState(false);
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);
  const [confirmReactivate, setConfirmReactivate] = useState(false);
  const [reactivatePrimaryOverride, setReactivatePrimaryOverride] = useState<'preserve' | 'true' | 'false'>(
    'preserve',
  );

  const [showHistory, setShowHistory] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<readonly TaxonomyHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Registration / edit form fields (value is strictly string, never coerced to number!)
  const [productId, setProductId] = useState('');
  const [packagingId, setPackagingId] = useState('');
  const [symbology, setSymbology] = useState<BarcodeSymbology>(BarcodeSymbology.Ean13);
  const [barcodeValue, setBarcodeValue] = useState('');
  const [isPrimary, setIsPrimary] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const isDirty = useMemo(() => {
    if (mode === 'create') {
      return productId.length > 0 || packagingId.length > 0 || barcodeValue.length > 0;
    }
    if (mode === 'detail' && selected && selected.lifecycleStatus === TaxonomyLifecycleStatus.Active) {
      return isPrimary !== selected.isPrimary;
    }
    return false;
  }, [mode, selected, productId, packagingId, barcodeValue, isPrimary]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    const g = guardRef.current;
    const lg = lookupGuardRef.current;
    const hg = historyGuardRef.current;
    return () => {
      g.reset();
      lg.reset();
      hg.reset();
    };
  }, []);

  useEffect(() => {
    guardRef.current.reset();
    lookupGuardRef.current.reset();
    historyGuardRef.current.reset();
    setMode('list');
    setItems([]);
    setTotal(0);
    setSelected(null);
    setLookupResult(null);
    setLookupError(null);
    setAuthBlocked(false);
    setListError(null);
    setFormError(null);
    setSuccessMessage(null);
    setConfirmDeactivate(false);
    setConfirmReactivate(false);
    setShowHistory(false);
    onDirtyChange?.(false);
  }, [contextKey, onDirtyChange]);

  const loadBarcodes = useCallback(async () => {
    const token = guardRef.current.begin();
    setLoading(true);
    setListError(null);
    setAuthBlocked(false);
    try {
      const res = await listBarcodes(
        {
          // Pass exact string without trimming to preserve leading zeros.
          search: search.length > 0 ? search : undefined,
          symbology: symbologyFilter || undefined,
          lifecycleStatus: lifecycleFilter || undefined,
          limit: 100,
        },
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) return;
      setItems(res.data.items);
      setTotal(res.data.total);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) return;
      if (err instanceof TaxonomyApiError && err.apiCode === ApiErrorCode.Unauthorized) {
        setAuthBlocked(true);
      }
      setListError(formatTaxonomyErrorMessage(err));
      setItems([]);
      setTotal(0);
    } finally {
      if (token.isCurrent()) setLoading(false);
    }
  }, [search, symbologyFilter, lifecycleFilter, clientOptions, contextKey]);

  useEffect(() => {
    void loadBarcodes();
  }, [loadBarcodes]);

  function clearFeedback() {
    setFormError(null);
    setValidationError(null);
    setSuccessMessage(null);
    setVersionConflict(false);
    setConfirmDeactivate(false);
    setConfirmReactivate(false);
  }

  async function handleLookup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLookupError(null);
    setLookupResult(null);

    const check = validateStrictBarcodeInput(lookupValue, lookupSymbology);
    if (!check.valid) {
      setLookupError(check.message);
      return;
    }

    const token = lookupGuardRef.current.begin();
    setLookupLoading(true);
    try {
      const res = await lookupBarcode(
        lookupSymbology,
        lookupValue,
        lookupIncludeInactive,
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) return;
      setLookupResult(res.data);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) return;
      setLookupError(formatTaxonomyErrorMessage(err));
    } finally {
      if (token.isCurrent()) setLookupLoading(false);
    }
  }

  function openCreate() {
    clearFeedback();
    setSelected(null);
    setProductId('');
    setPackagingId('');
    setSymbology(BarcodeSymbology.Ean13);
    setBarcodeValue('');
    setIsPrimary(false);
    setShowHistory(false);
    setMode('create');
  }

  async function openDetail(record: ProductBarcodeRecord) {
    clearFeedback();
    setSelected(record);
    setProductId(record.productId);
    setPackagingId(record.packagingId);
    setSymbology(record.symbology);
    setBarcodeValue(record.value);
    setIsPrimary(record.isPrimary);
    setShowHistory(false);
    setMode('detail');
    try {
      const latest = await getBarcode(record.id, clientOptions);
      setSelected(latest.data);
      setIsPrimary(latest.data.isPrimary);
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleReloadLatest() {
    if (!selected) return;
    clearFeedback();
    try {
      const latest = await getBarcode(selected.id, clientOptions);
      setSelected(latest.data);
      setIsPrimary(latest.data.isPrimary);
      setSuccessMessage(`Reloaded barcode ${latest.data.value} (v${latest.data.version}).`);
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    clearFeedback();

    if (mode === 'create') {
      const check = validateStrictBarcodeInput(barcodeValue, symbology);
      if (!check.valid) {
        setValidationError(check.message);
        return;
      }
      setSubmitting(true);
      try {
        const created = await createBarcode(
          {
            productId: productId.trim(),
            packagingId: packagingId.trim(),
            symbology,
            value: barcodeValue, // verbatim string preserving leading zeros
            isPrimary,
          },
          generateIdempotencyKey(),
          clientOptions,
        );
        setSelected(created.data);
        setBarcodeValue(created.data.value);
        setIsPrimary(created.data.isPrimary);
        setMode('detail');
        setSuccessMessage(`Registered barcode ${created.data.value} (v${created.data.version}).`);
        void loadBarcodes();
      } catch (err) {
        setFormError(formatTaxonomyErrorMessage(err));
      } finally {
        setSubmitting(false);
      }
    } else if (selected) {
      setSubmitting(true);
      try {
        const updated = await updateBarcode(
          selected.id,
          { expectedVersion: selected.version, isPrimary },
          generateIdempotencyKey(),
          clientOptions,
        );
        setSelected(updated.data);
        setIsPrimary(updated.data.isPrimary);
        setSuccessMessage(`Updated barcode ${updated.data.value} (v${updated.data.version}).`);
        void loadBarcodes();
      } catch (err) {
        if (err instanceof TaxonomyApiError && err.taxonomyCode === 'VERSION_CONFLICT') {
          setVersionConflict(true);
        }
        setFormError(formatTaxonomyErrorMessage(err));
      } finally {
        setSubmitting(false);
      }
    }
  }

  async function handleDeactivate(reason: string) {
    if (!selected) return;
    setSubmitting(true);
    clearFeedback();
    try {
      const res = await deactivateBarcode(
        selected.id,
        { expectedVersion: selected.version, reason },
        generateIdempotencyKey(),
        clientOptions,
      );
      setSelected(res.data);
      setIsPrimary(res.data.isPrimary);
      setSuccessMessage(`Deactivated barcode ${res.data.value} (v${res.data.version}).`);
      void loadBarcodes();
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReactivate(reason: string) {
    if (!selected) return;
    setSubmitting(true);
    clearFeedback();
    try {
      const res = await reactivateBarcode(
        selected.id,
        {
          expectedVersion: selected.version,
          reason,
          ...(reactivatePrimaryOverride === 'preserve'
            ? {}
            : { isPrimary: reactivatePrimaryOverride === 'true' }),
        },
        generateIdempotencyKey(),
        clientOptions,
      );
      setSelected(res.data);
      setIsPrimary(res.data.isPrimary);
      setReactivatePrimaryOverride('preserve');
      setSuccessMessage(`Reactivated barcode ${res.data.value} (v${res.data.version}).`);
      void loadBarcodes();
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleHistory() {
    if (!selected) return;
    if (showHistory) {
      setShowHistory(false);
      return;
    }
    setShowHistory(true);
    setHistoryLoading(true);
    setHistoryError(null);
    const token = historyGuardRef.current.begin();
    try {
      const res = await getBarcodeHistory(selected.id, {
        ...clientOptions,
        signal: token.signal,
      });
      if (!token.isCurrent()) return;
      setHistoryEntries(res.data);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) return;
      setHistoryError(formatTaxonomyErrorMessage(err));
    } finally {
      if (token.isCurrent()) setHistoryLoading(false);
    }
  }

  if (mode === 'list' && authBlocked) {
    return (
      <TaxonomyAuthBlockedBanner
        message={listError ?? 'Authentication required.'}
        onRetry={() => void loadBarcodes()}
      />
    );
  }

  return (
    <div className="space-y-4">
      <TaxonomyFeedbackBanner
        successMessage={successMessage}
        errorMessage={mode === 'list' ? listError : formError}
        versionConflict={versionConflict}
        onReloadLatest={() => void handleReloadLatest()}
      />

      {pendingBackPrompt && (
        <UnsavedChangesBanner
          onDiscard={() => {
            setPendingBackPrompt(false);
            setSelected(null);
            setMode('list');
            void loadBarcodes();
          }}
          onKeepEditing={() => setPendingBackPrompt(false)}
        />
      )}

      {mode === 'list' && (
        <>
          <form
            onSubmit={(e) => void handleLookup(e)}
            className="border border-slate-200 bg-white rounded-lg p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Barcode className="w-4 h-4 text-slate-600" aria-hidden="true" />
                <span>Exact barcode lookup (leading zeros preserved)</span>
              </h2>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={lookupIncludeInactive}
                  onChange={(e) => setLookupIncludeInactive(e.target.checked)}
                />
                <span>Include deactivated/archived</span>
              </label>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <select
                aria-label="Lookup barcode symbology"
                value={lookupSymbology}
                onChange={(e) => setLookupSymbology(e.target.value as BarcodeSymbology)}
                className="sm:w-64 px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                {Object.values(BarcodeSymbology).map((sym) => (
                  <option key={sym} value={sym}>
                    {formatSymbologyLabel(sym)}
                  </option>
                ))}
              </select>
              <input
                type="text"
                inputMode={
                  lookupSymbology === BarcodeSymbology.Ean8 ||
                  lookupSymbology === BarcodeSymbology.Ean13 ||
                  lookupSymbology === BarcodeSymbology.UpcA ||
                  lookupSymbology === BarcodeSymbology.Itf14
                    ? 'numeric'
                    : 'text'
                }
                aria-label="Barcode value to look up"
                value={lookupValue}
                onChange={(e) => setLookupValue(e.target.value)}
                placeholder="Enter exact barcode string (e.g. 0012345678905)"
                className="flex-1 min-w-0 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                disabled={lookupLoading}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
              >
                {lookupLoading ? 'Looking up…' : 'Lookup'}
              </button>
            </div>
            {lookupError && (
              <p role="alert" className="text-xs text-red-700">
                {lookupError}
              </p>
            )}
            {lookupResult && (
              <div
                role="status"
                className="border border-emerald-200 bg-emerald-50/60 rounded-md p-3 text-xs text-emerald-950 font-mono"
              >
                {isBarcodeLookupResult(lookupResult) ? (
                  <div>
                    Found active {lookupResult.barcode.symbology} {lookupResult.barcode.value} →
                    product {lookupResult.productId}, packaging {lookupResult.packaging.code}, direct
                    ratio {formatRationalDisplay(lookupResult.directBaseQtyPerPackage)}
                  </div>
                ) : (
                  <div>
                    Found {lookupResult.symbology} {lookupResult.value} (
                    {formatTaxonomyLifecycleLabel(lookupResult.lifecycleStatus)}, v
                    {lookupResult.version}) → packaging {lookupResult.packagingId}
                  </div>
                )}
              </div>
            )}
          </form>

          <div className="border border-slate-200 bg-white rounded-lg p-4 flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
            <div className="flex flex-col sm:flex-row gap-3 flex-1 min-w-0">
              <label className="relative flex-1 min-w-0">
                <span className="sr-only">Search barcodes exactly</span>
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search exact barcode digits/text"
                  className="w-full pl-9 pr-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md"
                />
              </label>
              <select
                aria-label="Filter by symbology"
                value={symbologyFilter}
                onChange={(e) => setSymbologyFilter(e.target.value as BarcodeSymbology | '')}
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              >
                <option value="">All symbologies</option>
                {Object.values(BarcodeSymbology).map((sym) => (
                  <option key={sym} value={sym}>
                    {sym}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter by lifecycle status"
                value={lifecycleFilter}
                onChange={(e) => setLifecycleFilter(e.target.value as TaxonomyLifecycleStatus | '')}
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              >
                <option value="">All statuses</option>
                <option value={TaxonomyLifecycleStatus.Active}>Active</option>
                <option value={TaxonomyLifecycleStatus.Archived}>Archived</option>
              </select>
            </div>
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Register Barcode</span>
            </button>
          </div>

          <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Barcode Value</th>
                  <th className="py-2.5 px-4">Symbology</th>
                  <th className="py-2.5 px-4">Product / Packaging</th>
                  <th className="py-2.5 px-4">Primary</th>
                  <th className="py-2.5 px-4">Check Digit</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {loading && items.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 px-4 text-center text-slate-500">
                      Loading barcodes…
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 px-4 text-center text-slate-500">
                      No barcodes registered ({total} total).
                    </td>
                  </tr>
                ) : (
                  items.map((bc) => (
                    <tr key={bc.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono text-slate-900 font-medium whitespace-nowrap">
                        {bc.value}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                        {bc.symbology}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                        {bc.productId} / {bc.packagingId}
                      </td>
                      <td className="py-3 px-4 text-slate-800 whitespace-nowrap">
                        {bc.isPrimary ? 'Primary' : 'Secondary'}
                      </td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        {bc.checkDigitVerified ? 'Verified' : 'N/A'}
                      </td>
                      <td
                        className={`py-3 px-4 font-medium whitespace-nowrap ${getTaxonomyLifecycleClass(
                          bc.lifecycleStatus,
                        )}`}
                      >
                        {formatTaxonomyLifecycleLabel(bc.lifecycleStatus)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => void openDetail(bc)}
                          className="px-3 py-1.5 font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                        >
                          Open
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {(mode === 'create' || (mode === 'detail' && selected)) && (
        <div className="space-y-5">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="border border-slate-200 bg-white rounded-lg p-6 space-y-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                {mode === 'create' ? 'Register packaging barcode' : `Barcode ${selected?.value}`}
              </h2>
              {selected && (
                <span className="text-xs font-mono text-slate-500">
                  {selected.id} · v{selected.version} ·{' '}
                  {formatTaxonomyLifecycleLabel(selected.lifecycleStatus)}
                </span>
              )}
            </div>

            {validationError && (
              <div
                role="alert"
                className="border border-red-200 bg-red-50/60 rounded-md p-3 text-xs text-red-800"
              >
                {validationError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Product ID</span>
                <input
                  type="text"
                  required
                  disabled={mode === 'detail' || submitting}
                  value={productId}
                  onChange={(e) => setProductId(e.target.value)}
                  placeholder="prod_..."
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Packaging ID</span>
                <input
                  type="text"
                  required
                  disabled={mode === 'detail' || submitting}
                  value={packagingId}
                  onChange={(e) => setPackagingId(e.target.value)}
                  placeholder="pkg_..."
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Symbology</span>
                <select
                  disabled={mode === 'detail' || submitting}
                  value={symbology}
                  onChange={(e) => setSymbology(e.target.value as BarcodeSymbology)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                >
                  {Object.values(BarcodeSymbology).map((sym) => (
                    <option key={sym} value={sym}>
                      {formatSymbologyLabel(sym)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  Barcode value (exact string, leading zeros preserved)
                </span>
                <input
                  type="text"
                  inputMode={
                    symbology === BarcodeSymbology.Ean8 ||
                    symbology === BarcodeSymbology.Ean13 ||
                    symbology === BarcodeSymbology.UpcA ||
                    symbology === BarcodeSymbology.Itf14
                      ? 'numeric'
                      : 'text'
                  }
                  required
                  disabled={mode === 'detail' || submitting}
                  value={barcodeValue}
                  aria-describedby="barcode-symbology-hint"
                  onChange={(e) => setBarcodeValue(e.target.value)}
                  placeholder="0012345678905"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
            </div>

            <p id="barcode-symbology-hint" className="text-xs text-slate-600">
              {getSymbologyHint(symbology)}
            </p>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                disabled={
                  submitting ||
                  selected?.lifecycleStatus === TaxonomyLifecycleStatus.Archived
                }
                checked={isPrimary}
                onChange={(e) => setIsPrimary(e.target.checked)}
              />
              <span>Primary active barcode for this packaging configuration</span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (isDirty) setPendingBackPrompt(true);
                    else {
                      setSelected(null);
                      setMode('list');
                    }
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                >
                  Back to Barcodes
                </button>
                {selected && (
                  <button
                    type="button"
                    onClick={() => void handleToggleHistory()}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                  >
                    {showHistory ? 'Hide History' : 'View History'}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selected && selected.lifecycleStatus === TaxonomyLifecycleStatus.Active && (
                  <>
                    <button
                      type="button"
                      onClick={() => setConfirmDeactivate(true)}
                      className="px-3 py-1.5 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md cursor-pointer"
                    >
                      Deactivate
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
                    >
                      {submitting ? 'Saving…' : 'Update Primary Flag'}
                    </button>
                  </>
                )}
                {selected && selected.lifecycleStatus === TaxonomyLifecycleStatus.Archived && (
                  <button
                    type="button"
                    onClick={() => setConfirmReactivate(true)}
                    className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                  >
                    Reactivate Barcode
                  </button>
                )}
                {mode === 'create' && (
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
                  >
                    {submitting ? 'Registering…' : 'Register Barcode'}
                  </button>
                )}
              </div>
            </div>
          </form>

          {confirmDeactivate && selected && (
            <InlineConfirmPanel
              title={`Deactivate barcode ${selected.value}`}
              description="Deactivation preserves barcode identity permanently (it is never recycled across products or packaging)."
              confirmLabel="Confirm Deactivation"
              requireReason
              submitting={submitting}
              onConfirm={handleDeactivate}
              onCancel={() => setConfirmDeactivate(false)}
            />
          )}

          {confirmReactivate && selected && (
            <InlineConfirmPanel
              title={`Reactivate barcode ${selected.value}`}
              description="Re-activates this barcode for its original product and packaging. You may preserve or override its primary designation."
              confirmLabel="Confirm Reactivation"
              requireReason
              submitting={submitting}
              extraContent={
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-amber-950">Primary designation</span>
                  <select
                    value={reactivatePrimaryOverride}
                    onChange={(e) =>
                      setReactivatePrimaryOverride(e.target.value as 'preserve' | 'true' | 'false')
                    }
                    className="w-full sm:w-64 px-3 py-1.5 text-xs bg-white border border-amber-300 rounded-md"
                  >
                    <option value="preserve">
                      Preserve existing ({selected.isPrimary ? 'primary' : 'secondary'})
                    </option>
                    <option value="true">Set as primary</option>
                    <option value="false">Set as secondary</option>
                  </select>
                </label>
              }
              onConfirm={handleReactivate}
              onCancel={() => setConfirmReactivate(false)}
            />
          )}

          {showHistory && (
            <TaxonomyHistorySection
              entries={historyEntries}
              loading={historyLoading}
              error={historyError}
            />
          )}
        </div>
      )}
    </div>
  );
}
