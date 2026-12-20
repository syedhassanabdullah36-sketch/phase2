import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Lock, Plus, Search } from 'lucide-react';
import {
  ApiErrorCode,
  normalizeTaxonomyCode,
  RoundingMode,
  TaxonomyError,
  TaxonomyLifecycleStatus,
  type ProductPackagingRecord,
  type TaxonomyHistoryEntry,
  type UnitRecord,
} from '../../shared/index.ts';
import {
  archivePackaging,
  convertPackagingFromBase,
  convertPackagingToBase,
  createPackaging,
  formatTaxonomyErrorMessage,
  generateIdempotencyKey,
  getPackaging,
  getPackagingHistory,
  getPackagingSnapshot,
  isAbortedError,
  listPackaging,
  listUnits,
  lockPackaging,
  RequestGuard,
  TaxonomyApiError,
  updatePackaging,
  type PackagingConversionResultDto,
  type PackagingConversionSnapshotDto,
  type TaxonomyClientOptions,
} from '../../services/taxonomyClient.ts';
import {
  formatRationalDisplay,
  formatRoundingModeLabel,
  formatTaxonomyLifecycleLabel,
  getTaxonomyLifecycleClass,
  InlineConfirmPanel,
  TaxonomyAuthBlockedBanner,
  TaxonomyFeedbackBanner,
  TaxonomyHistorySection,
  UnsavedChangesBanner,
  validatePositiveIntegerString,
} from './taxonomyUiHelpers.tsx';

type PackagingMode = 'list' | 'create' | 'detail';

export interface PackagingPanelProps {
  readonly contextKey: string;
  readonly clientOptions?: TaxonomyClientOptions;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

export function PackagingPanel({
  contextKey,
  clientOptions,
  onDirtyChange,
}: PackagingPanelProps) {
  const guardRef = useRef(new RequestGuard());
  const historyGuardRef = useRef(new RequestGuard());

  const [mode, setMode] = useState<PackagingMode>('list');
  const [items, setItems] = useState<readonly ProductPackagingRecord[]>([]);
  const [units, setUnits] = useState<readonly UnitRecord[]>([]);
  const [productFilter, setProductFilter] = useState('');
  const [search, setSearch] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState<TaxonomyLifecycleStatus | ''>('');

  const [loading, setLoading] = useState(true);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [versionConflict, setVersionConflict] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [selected, setSelected] = useState<ProductPackagingRecord | null>(null);
  const [pendingBackPrompt, setPendingBackPrompt] = useState(false);
  const [confirmLock, setConfirmLock] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const [snapshot, setSnapshot] = useState<PackagingConversionSnapshotDto | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<readonly TaxonomyHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Direct packaging conversion state
  const [convDirection, setConvDirection] = useState<'to_base' | 'from_base'>('to_base');
  const [convQty, setConvQty] = useState('1');
  const [convRounding, setConvRounding] = useState<RoundingMode>(RoundingMode.HalfUp);
  const [convResult, setConvResult] = useState<PackagingConversionResultDto | null>(null);

  // Form fields
  const [productId, setProductId] = useState('');
  const [code, setCode] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameUr, setNameUr] = useState('');
  const [unitId, setUnitId] = useState('');
  const [baseUnitId, setBaseUnitId] = useState('');
  const [ratioNumerator, setRatioNumerator] = useState('1');
  const [ratioDenominator, setRatioDenominator] = useState('1');
  const [parentPackagingId, setParentPackagingId] = useState('');
  const [grossWeightGrams, setGrossWeightGrams] = useState('');
  const [netWeightGrams, setNetWeightGrams] = useState('');
  const [isDefaultStock, setIsDefaultStock] = useState(false);
  const [isDefaultSales, setIsDefaultSales] = useState(false);
  const [isDefaultPurchase, setIsDefaultPurchase] = useState(false);

  const isReadOnly =
    mode === 'detail' &&
    Boolean(selected && (selected.lifecycleStatus === TaxonomyLifecycleStatus.Archived || selected.isLocked));

  const isDirty = useMemo(() => {
    if (mode === 'create') {
      return productId.length > 0 || code.length > 0 || nameEn.length > 0 || nameUr.length > 0;
    }
    if (mode === 'detail' && selected && !isReadOnly) {
      return (
        nameEn !== selected.nameEn ||
        nameUr !== selected.nameUr ||
        parentPackagingId !== (selected.parentPackagingId ?? '') ||
        grossWeightGrams !== (selected.grossWeightGrams ?? '') ||
        netWeightGrams !== (selected.netWeightGrams ?? '') ||
        isDefaultStock !== selected.isDefaultStock ||
        isDefaultSales !== selected.isDefaultSales ||
        isDefaultPurchase !== selected.isDefaultPurchase
      );
    }
    return false;
  }, [
    mode,
    selected,
    isReadOnly,
    productId,
    code,
    nameEn,
    nameUr,
    parentPackagingId,
    grossWeightGrams,
    netWeightGrams,
    isDefaultStock,
    isDefaultSales,
    isDefaultPurchase,
  ]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    const g = guardRef.current;
    const hg = historyGuardRef.current;
    return () => {
      g.reset();
      hg.reset();
    };
  }, []);

  useEffect(() => {
    guardRef.current.reset();
    historyGuardRef.current.reset();
    setMode('list');
    setItems([]);
    setUnits([]);
    setSelected(null);
    setSnapshot(null);
    setConvResult(null);
    setAuthBlocked(false);
    setListError(null);
    setFormError(null);
    setSuccessMessage(null);
    setShowHistory(false);
    setConfirmLock(false);
    setConfirmArchive(false);
    onDirtyChange?.(false);
  }, [contextKey, onDirtyChange]);

  const loadData = useCallback(async () => {
    const token = guardRef.current.begin();
    setLoading(true);
    setListError(null);
    setAuthBlocked(false);
    try {
      const [pkgRes, unitRes] = await Promise.all([
        listPackaging(
          {
            productId: productFilter.trim() || undefined,
            search: search.trim() || undefined,
            lifecycleStatus: lifecycleFilter || undefined,
            limit: 100,
          },
          { ...clientOptions, signal: token.signal },
        ),
        listUnits({ limit: 100 }, { ...clientOptions, signal: token.signal }),
      ]);
      if (!token.isCurrent()) return;
      setItems(pkgRes.data.items);
      setUnits(unitRes.data.items);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) return;
      if (err instanceof TaxonomyApiError && err.apiCode === ApiErrorCode.Unauthorized) {
        setAuthBlocked(true);
      }
      setListError(formatTaxonomyErrorMessage(err));
      setItems([]);
    } finally {
      if (token.isCurrent()) setLoading(false);
    }
  }, [productFilter, search, lifecycleFilter, clientOptions, contextKey]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const unitLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const u of units) m.set(u.id, `${u.code} (${u.symbol})`);
    return m;
  }, [units]);

  function hydrateForm(record: ProductPackagingRecord | null) {
    setProductId(record?.productId ?? productFilter);
    setCode(record?.code ?? '');
    setNameEn(record?.nameEn ?? '');
    setNameUr(record?.nameUr ?? '');
    setUnitId(record?.unitId ?? '');
    setBaseUnitId(record?.baseUnitId ?? '');
    setRatioNumerator(record?.baseQtyPerPackage.numerator ?? '1');
    setRatioDenominator(record?.baseQtyPerPackage.denominator ?? '1');
    setParentPackagingId(record?.parentPackagingId ?? '');
    setGrossWeightGrams(record?.grossWeightGrams ?? '');
    setNetWeightGrams(record?.netWeightGrams ?? '');
    setIsDefaultStock(record?.isDefaultStock ?? false);
    setIsDefaultSales(record?.isDefaultSales ?? false);
    setIsDefaultPurchase(record?.isDefaultPurchase ?? false);
  }

  function clearFeedback() {
    setFormError(null);
    setSuccessMessage(null);
    setVersionConflict(false);
    setConfirmLock(false);
    setConfirmArchive(false);
  }

  function openCreate() {
    clearFeedback();
    setSelected(null);
    setSnapshot(null);
    setConvResult(null);
    setShowHistory(false);
    hydrateForm(null);
    setMode('create');
  }

  async function openDetail(pkg: ProductPackagingRecord) {
    clearFeedback();
    setSelected(pkg);
    setSnapshot(null);
    setConvResult(null);
    setShowHistory(false);
    hydrateForm(pkg);
    setMode('detail');
    try {
      const latest = await getPackaging(pkg.id, clientOptions);
      setSelected(latest.data);
      hydrateForm(latest.data);
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleReloadLatest() {
    if (!selected) return;
    clearFeedback();
    try {
      const latest = await getPackaging(selected.id, clientOptions);
      setSelected(latest.data);
      hydrateForm(latest.data);
      setSuccessMessage(`Reloaded packaging ${latest.data.code} (v${latest.data.version}).`);
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isReadOnly) return;
    clearFeedback();
    setSubmitting(true);
    try {
      if (mode === 'create') {
        const numCheck = validatePositiveIntegerString(ratioNumerator, 'Ratio numerator');
        if (!numCheck.valid) {
          setFormError(numCheck.message);
          return;
        }
        const denCheck = validatePositiveIntegerString(ratioDenominator, 'Ratio denominator');
        if (!denCheck.valid) {
          setFormError(denCheck.message);
          return;
        }
        const created = await createPackaging(
          {
            productId: productId.trim(),
            code: normalizeTaxonomyCode(code, 'code'),
            nameEn: nameEn.trim(),
            nameUr: nameUr.trim(),
            unitId: unitId.trim(),
            baseUnitId: baseUnitId.trim(),
            baseQtyPerPackage: {
              numerator: numCheck.value,
              denominator: denCheck.value,
            },
            parentPackagingId: parentPackagingId.trim() || null,
            grossWeightGrams: grossWeightGrams.trim() || null,
            netWeightGrams: netWeightGrams.trim() || null,
            isDefaultStock,
            isDefaultSales,
            isDefaultPurchase,
          },
          generateIdempotencyKey(),
          clientOptions,
        );
        setSelected(created.data);
        hydrateForm(created.data);
        setMode('detail');
        setSuccessMessage(
          `Created packaging ${created.data.code} (ratio ${formatRationalDisplay(created.data.baseQtyPerPackage)}, v${created.data.version}).`,
        );
        void loadData();
      } else if (selected) {
        const updated = await updatePackaging(
          selected.id,
          {
            expectedVersion: selected.version,
            nameEn: nameEn.trim(),
            nameUr: nameUr.trim(),
            parentPackagingId: parentPackagingId.trim() || null,
            grossWeightGrams: grossWeightGrams.trim() || null,
            netWeightGrams: netWeightGrams.trim() || null,
            isDefaultStock,
            isDefaultSales,
            isDefaultPurchase,
          },
          generateIdempotencyKey(),
          clientOptions,
        );
        setSelected(updated.data);
        hydrateForm(updated.data);
        setSuccessMessage(`Updated packaging ${updated.data.code} (v${updated.data.version}).`);
        void loadData();
      }
    } catch (err) {
      if (err instanceof TaxonomyError) {
        setFormError(err.message);
      } else {
        if (err instanceof TaxonomyApiError && err.taxonomyCode === 'VERSION_CONFLICT') {
          setVersionConflict(true);
        }
        setFormError(formatTaxonomyErrorMessage(err));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLock() {
    if (!selected) return;
    setSubmitting(true);
    clearFeedback();
    try {
      const locked = await lockPackaging(
        selected.id,
        { expectedVersion: selected.version },
        generateIdempotencyKey(),
        clientOptions,
      );
      setSelected(locked.data);
      hydrateForm(locked.data);
      setSuccessMessage(`Locked packaging ${locked.data.code} (v${locked.data.version}).`);
      void loadData();
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchive(reason: string) {
    if (!selected) return;
    setSubmitting(true);
    clearFeedback();
    try {
      const archived = await archivePackaging(
        selected.id,
        { expectedVersion: selected.version, reason },
        generateIdempotencyKey(),
        clientOptions,
      );
      setSelected(archived.data);
      hydrateForm(archived.data);
      setSuccessMessage(`Archived packaging ${archived.data.code} (v${archived.data.version}).`);
      void loadData();
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCaptureSnapshot() {
    if (!selected) return;
    setFormError(null);
    try {
      const res = await getPackagingSnapshot(selected.id, clientOptions);
      setSnapshot(res.data);
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleConvert(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    setFormError(null);
    setConvResult(null);
    try {
      const payload = {
        packagingId: selected.id,
        quantityDecimal: convQty,
        roundingMode: convRounding,
      };
      const res =
        convDirection === 'to_base'
          ? await convertPackagingToBase(payload, clientOptions)
          : await convertPackagingFromBase(payload, clientOptions);
      setConvResult(res.data);
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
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
      const res = await getPackagingHistory(selected.id, {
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
        onRetry={() => void loadData()}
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
            void loadData();
          }}
          onKeepEditing={() => setPendingBackPrompt(false)}
        />
      )}

      {mode === 'list' && (
        <>
          <div className="border border-slate-200 bg-white rounded-lg p-4 flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
            <div className="flex flex-col sm:flex-row gap-3 flex-1 min-w-0">
              <label className="relative flex-1 min-w-0">
                <span className="sr-only">Search packaging</span>
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search packaging code or name"
                  className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                />
              </label>
              <label className="shrink-0">
                <span className="sr-only">Filter by product ID</span>
                <input
                  type="text"
                  value={productFilter}
                  onChange={(e) => setProductFilter(e.target.value)}
                  placeholder="Filter productId"
                  className="w-full sm:w-44 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md"
                />
              </label>
              <label className="shrink-0">
                <span className="sr-only">Filter by lifecycle status</span>
                <select
                  value={lifecycleFilter}
                  onChange={(e) => setLifecycleFilter(e.target.value as TaxonomyLifecycleStatus | '')}
                  className="w-full sm:w-36 px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="">All statuses</option>
                  <option value={TaxonomyLifecycleStatus.Active}>Active</option>
                  <option value={TaxonomyLifecycleStatus.Archived}>Archived</option>
                </select>
              </label>
            </div>
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>New Packaging</span>
            </button>
          </div>

          <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Code / Product</th>
                  <th className="py-2.5 px-4">Name (EN / UR)</th>
                  <th className="py-2.5 px-4">Unit → Base Unit</th>
                  <th className="py-2.5 px-4">Exact Base Ratio</th>
                  <th className="py-2.5 px-4">Defaults</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Version</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {loading && items.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 px-4 text-center text-slate-500">
                      Loading packaging configurations…
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 px-4 text-center text-slate-500">
                      No packaging configurations found.
                    </td>
                  </tr>
                ) : (
                  items.map((pkg) => {
                    const defaults = [
                      pkg.isDefaultStock ? 'Stock' : null,
                      pkg.isDefaultSales ? 'Sales' : null,
                      pkg.isDefaultPurchase ? 'Purchase' : null,
                    ].filter(Boolean);
                    return (
                      <tr key={pkg.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4 font-mono whitespace-nowrap">
                          <div className="text-slate-900 font-medium">{pkg.code}</div>
                          <div className="text-slate-500">{pkg.productId}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-900 font-medium">{pkg.nameEn}</div>
                          <div dir="rtl" lang="ur" className="text-slate-600 text-right">
                            {pkg.nameUr}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                          {unitLabelMap.get(pkg.unitId) ?? pkg.unitId} →{' '}
                          {unitLabelMap.get(pkg.baseUnitId) ?? pkg.baseUnitId}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-900 whitespace-nowrap">
                          {formatRationalDisplay(pkg.baseQtyPerPackage)}
                        </td>
                        <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                          {defaults.length > 0 ? defaults.join(', ') : '—'}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className={getTaxonomyLifecycleClass(pkg.lifecycleStatus)}>
                            {formatTaxonomyLifecycleLabel(pkg.lifecycleStatus)}
                          </span>
                          {pkg.isLocked && (
                            <span className="ml-2 inline-flex items-center gap-1 text-slate-700 font-medium">
                              <Lock className="w-3 h-3" aria-hidden="true" />
                              Locked
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-600">
                          v{pkg.version}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => void openDetail(pkg)}
                            className="px-3 py-1.5 font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                          >
                            Open
                          </button>
                        </td>
                      </tr>
                    );
                  })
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
                {mode === 'create' ? 'Create product packaging' : `Packaging ${selected?.code}`}
              </h2>
              {selected && (
                <span className="text-xs font-mono text-slate-500">
                  {selected.id} · v{selected.version} ·{' '}
                  {formatTaxonomyLifecycleLabel(selected.lifecycleStatus)}
                  {selected.isLocked ? ' · Locked' : ''}
                </span>
              )}
            </div>

            {isReadOnly && (
              <div className="border border-slate-200 bg-slate-50 rounded-md p-3 text-xs text-slate-700">
                This packaging configuration is read-only ({selected?.isLocked ? 'locked' : 'archived'}).
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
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
                <span className="text-xs font-medium text-slate-700">Packaging code</span>
                <input
                  type="text"
                  required
                  disabled={mode === 'detail' || submitting}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="CARTON-24"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  Display parent packaging ID (informational only)
                </span>
                <input
                  type="text"
                  disabled={isReadOnly || submitting}
                  value={parentPackagingId}
                  onChange={(e) => setParentPackagingId(e.target.value)}
                  placeholder="Never used in conversions"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Name (English)</span>
                <input
                  type="text"
                  required
                  disabled={isReadOnly || submitting}
                  value={nameEn}
                  onChange={(e) => setNameEn(e.target.value)}
                  placeholder="Carton of 24"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Name (Urdu)</span>
                <input
                  type="text"
                  dir="rtl"
                  lang="ur"
                  required
                  disabled={isReadOnly || submitting}
                  value={nameUr}
                  onChange={(e) => setNameUr(e.target.value)}
                  placeholder="کارٹن 24 عدد"
                  className="w-full px-3 py-2 text-sm text-right bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Packaging unit ID</span>
                <input
                  type="text"
                  required
                  list="packaging-unit-options"
                  disabled={mode === 'detail' || submitting}
                  value={unitId}
                  onChange={(e) => setUnitId(e.target.value)}
                  placeholder="unit_..."
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Product base unit ID (anchor)</span>
                <input
                  type="text"
                  required
                  list="packaging-unit-options"
                  disabled={mode === 'detail' || submitting}
                  value={baseUnitId}
                  onChange={(e) => setBaseUnitId(e.target.value)}
                  placeholder="unit_..."
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Base qty numerator (exact string)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  disabled={mode === 'detail' || submitting}
                  value={ratioNumerator}
                  onChange={(e) => setRatioNumerator(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Base qty denominator (exact string)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  disabled={mode === 'detail' || submitting}
                  value={ratioDenominator}
                  onChange={(e) => setRatioDenominator(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Gross weight grams (optional int)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={isReadOnly || submitting}
                  value={grossWeightGrams}
                  onChange={(e) => setGrossWeightGrams(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Net weight grams (optional int)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={isReadOnly || submitting}
                  value={netWeightGrams}
                  onChange={(e) => setNetWeightGrams(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
                />
              </label>
            </div>

            <datalist id="packaging-unit-options">
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.code} ({u.symbol})
                </option>
              ))}
            </datalist>

            <div className="flex flex-wrap gap-5 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={isReadOnly || submitting}
                  checked={isDefaultStock}
                  onChange={(e) => setIsDefaultStock(e.target.checked)}
                />
                <span>Default stock</span>
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={isReadOnly || submitting}
                  checked={isDefaultSales}
                  onChange={(e) => setIsDefaultSales(e.target.checked)}
                />
                <span>Default sales</span>
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={isReadOnly || submitting}
                  checked={isDefaultPurchase}
                  onChange={(e) => setIsDefaultPurchase(e.target.checked)}
                />
                <span>Default purchase</span>
              </label>
            </div>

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
                  Back to Packaging
                </button>
                {selected && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleCaptureSnapshot()}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                    >
                      Capture Snapshot
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleHistory()}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                    >
                      {showHistory ? 'Hide History' : 'View History'}
                    </button>
                  </>
                )}
              </div>
              {!isReadOnly && (
                <div className="flex flex-wrap items-center gap-2">
                  {selected && !selected.isLocked && (
                    <button
                      type="button"
                      onClick={() => setConfirmLock(true)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                    >
                      Lock
                    </button>
                  )}
                  {selected && (
                    <button
                      type="button"
                      onClick={() => setConfirmArchive(true)}
                      className="px-3 py-1.5 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md cursor-pointer"
                    >
                      Archive
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
                  >
                    {submitting
                      ? 'Saving…'
                      : mode === 'create'
                        ? 'Create Packaging'
                        : 'Save Changes'}
                  </button>
                </div>
              )}
            </div>
          </form>

          {confirmLock && selected && (
            <InlineConfirmPanel
              title={`Lock packaging ${selected.code}`}
              description="One-way permanent lock. Locked packaging cannot be unlocked or modified."
              confirmLabel="Confirm Lock"
              requireReason={false}
              submitting={submitting}
              onConfirm={() => void handleLock()}
              onCancel={() => setConfirmLock(false)}
            />
          )}

          {confirmArchive && selected && (
            <InlineConfirmPanel
              title={`Archive packaging ${selected.code}`}
              description="Non-destructive archive. Blocked if active child packaging configs or active barcodes still reference this record."
              confirmLabel="Confirm Archive"
              requireReason
              submitting={submitting}
              onConfirm={handleArchive}
              onCancel={() => setConfirmArchive(false)}
            />
          )}

          {selected && (
            <form
              onSubmit={(e) => void handleConvert(e)}
              className="border border-slate-200 bg-white rounded-lg p-5 space-y-3"
            >
              <h3 className="text-sm font-semibold text-slate-900">
                Direct packaging ↔ base unit converter (ratio {formatRationalDisplay(selected.baseQtyPerPackage)})
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <select
                  aria-label="Conversion direction"
                  value={convDirection}
                  onChange={(e) => setConvDirection(e.target.value as 'to_base' | 'from_base')}
                  className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="to_base">Packages → Base Unit</option>
                  <option value="from_base">Base Unit → Packages</option>
                </select>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Quantity to convert"
                  required
                  value={convQty}
                  onChange={(e) => setConvQty(e.target.value)}
                  className="px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
                />
                <select
                  aria-label="Rounding mode"
                  value={convRounding}
                  onChange={(e) => setConvRounding(e.target.value as RoundingMode)}
                  className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
                >
                  {Object.values(RoundingMode).map((modeVal) => (
                    <option key={modeVal} value={modeVal}>
                      {formatRoundingModeLabel(modeVal)}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                >
                  Convert
                </button>
              </div>
              {convResult && (
                <p role="status" className="text-xs text-emerald-900 font-mono">
                  {convResult.inputDecimal} → {convResult.outputDecimal} (scaled:{' '}
                  {convResult.outputQuantity}, factor: {formatRationalDisplay(convResult.appliedFactor)},{' '}
                  {convResult.roundingMode})
                </p>
              )}
            </form>
          )}

          {snapshot && (
            <section className="border border-slate-200 bg-white rounded-lg p-5 space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Immutable packaging conversion snapshot (schema v{snapshot.snapshotSchemaVersion})
              </h3>
              <pre className="text-[11px] font-mono bg-slate-50 border border-slate-200 rounded p-3 overflow-x-auto text-slate-800">
                {JSON.stringify(snapshot, null, 2)}
              </pre>
            </section>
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
