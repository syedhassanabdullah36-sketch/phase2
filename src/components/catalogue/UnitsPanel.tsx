import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Calculator, Lock, Plus } from 'lucide-react';
import {
  ApiErrorCode,
  normalizeTaxonomyCode,
  RoundingMode,
  TaxonomyError,
  TaxonomyLifecycleStatus,
  UnitDimension,
  type TaxonomyHistoryEntry,
  type UnitConversionRecord,
  type UnitRecord,
} from '../../shared/index.ts';
import {
  archiveUnit,
  archiveUnitConversion,
  convertUnitQuantity,
  createUnit,
  createUnitConversion,
  formatTaxonomyErrorMessage,
  generateIdempotencyKey,
  getUnit,
  getUnitConversionHistory,
  getUnitHistory,
  isAbortedError,
  listUnitConversions,
  listUnits,
  lockUnitConversion,
  reconstructHistoricalUnitConversion,
  RequestGuard,
  TaxonomyApiError,
  updateUnit,
  type TaxonomyClientOptions,
  type UnitConversionResultDto,
} from '../../services/taxonomyClient.ts';
import {
  formatDimensionLabel,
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

type UnitsSubView = 'units' | 'conversions' | 'calculator';

export interface UnitsPanelProps {
  readonly contextKey: string;
  readonly clientOptions?: TaxonomyClientOptions;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

export function UnitsPanel({ contextKey, clientOptions, onDirtyChange }: UnitsPanelProps) {
  const unitsGuardRef = useRef(new RequestGuard());
  const convGuardRef = useRef(new RequestGuard());
  const calcGuardRef = useRef(new RequestGuard());
  const historyGuardRef = useRef(new RequestGuard());

  const [subView, setSubView] = useState<UnitsSubView>('units');
  const [units, setUnits] = useState<readonly UnitRecord[]>([]);
  const [conversions, setConversions] = useState<readonly UnitConversionRecord[]>([]);
  const [dimensionFilter, setDimensionFilter] = useState<UnitDimension | ''>('');
  const [lifecycleFilter, setLifecycleFilter] = useState<TaxonomyLifecycleStatus | ''>('');

  const [loading, setLoading] = useState(true);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [versionConflict, setVersionConflict] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Unit form state
  const [unitFormOpen, setUnitFormOpen] = useState(false);
  const [selectedUnit, setSelectedUnit] = useState<UnitRecord | null>(null);
  const [unitCode, setUnitCode] = useState('');
  const [unitSymbol, setUnitSymbol] = useState('');
  const [unitNameEn, setUnitNameEn] = useState('');
  const [unitNameUr, setUnitNameUr] = useState('');
  const [unitDimension, setUnitDimension] = useState<UnitDimension>(UnitDimension.Mass);
  const [unitIsBase, setUnitIsBase] = useState(false);
  const [unitPrecision, setUnitPrecision] = useState<0 | 1 | 2 | 3>(3);
  const [confirmArchiveUnit, setConfirmArchiveUnit] = useState(false);
  const [pendingClosePrompt, setPendingClosePrompt] = useState(false);

  // Conversion form state
  const [convFormOpen, setConvFormOpen] = useState(false);
  const [convDimension, setConvDimension] = useState<UnitDimension>(UnitDimension.Mass);
  const [convFromId, setConvFromId] = useState('');
  const [convToId, setConvToId] = useState('');
  const [convNumerator, setConvNumerator] = useState('');
  const [convDenominator, setConvDenominator] = useState('1');
  const [convEffectiveFrom, setConvEffectiveFrom] = useState('2026-01-01T00:00:00Z');
  const [pendingLockConv, setPendingLockConv] = useState<UnitConversionRecord | null>(null);
  const [pendingArchiveConv, setPendingArchiveConv] = useState<UnitConversionRecord | null>(null);

  // Exact converter & historical reconstruction state
  const [calcFromId, setCalcFromId] = useState('');
  const [calcToId, setCalcToId] = useState('');
  const [calcQtyMode, setCalcQtyMode] = useState<'decimal' | 'scaled'>('decimal');
  const [calcQty, setCalcQty] = useState('1');
  const [calcRounding, setCalcRounding] = useState<RoundingMode>(RoundingMode.HalfUp);
  const [calcHistoricalIds, setCalcHistoricalIds] = useState('');
  const [calcResult, setCalcResult] = useState<UnitConversionResultDto | null>(null);
  const [calcLoading, setCalcLoading] = useState(false);

  // History viewer
  const [historyTitle, setHistoryTitle] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<readonly TaxonomyHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const unitDirty = useMemo(() => {
    if (!unitFormOpen) return false;
    if (!selectedUnit) {
      return (
        unitCode.length > 0 ||
        unitSymbol.length > 0 ||
        unitNameEn.length > 0 ||
        unitNameUr.length > 0
      );
    }
    if (selectedUnit.lifecycleStatus === TaxonomyLifecycleStatus.Archived) return false;
    return (
      unitSymbol !== selectedUnit.symbol ||
      unitNameEn !== selectedUnit.nameEn ||
      unitNameUr !== selectedUnit.nameUr ||
      unitPrecision !== selectedUnit.precisionDecimals
    );
  }, [unitFormOpen, selectedUnit, unitCode, unitSymbol, unitNameEn, unitNameUr, unitPrecision]);

  const convDirty = useMemo(
    () => convFormOpen && (convFromId.length > 0 || convToId.length > 0 || convNumerator.length > 0),
    [convFormOpen, convFromId, convToId, convNumerator],
  );

  useEffect(() => {
    onDirtyChange?.(unitDirty || convDirty);
  }, [unitDirty, convDirty, onDirtyChange]);

  useEffect(() => {
    const ug = unitsGuardRef.current;
    const cg = convGuardRef.current;
    const calcg = calcGuardRef.current;
    const hg = historyGuardRef.current;
    return () => {
      ug.reset();
      cg.reset();
      calcg.reset();
      hg.reset();
    };
  }, []);

  useEffect(() => {
    unitsGuardRef.current.reset();
    convGuardRef.current.reset();
    calcGuardRef.current.reset();
    historyGuardRef.current.reset();
    setUnits([]);
    setConversions([]);
    setAuthBlocked(false);
    setListError(null);
    setFeedbackError(null);
    setSuccessMessage(null);
    setUnitFormOpen(false);
    setSelectedUnit(null);
    setConvFormOpen(false);
    setCalcResult(null);
    setShowHistory(false);
    setHistoryEntries([]);
    setPendingLockConv(null);
    setPendingArchiveConv(null);
    setConfirmArchiveUnit(false);
    onDirtyChange?.(false);
  }, [contextKey, onDirtyChange]);

  const unitMap = useMemo(() => {
    const map = new Map<string, UnitRecord>();
    for (const u of units) map.set(u.id, u);
    return map;
  }, [units]);

  const loadAll = useCallback(async () => {
    const uToken = unitsGuardRef.current.begin();
    const cToken = convGuardRef.current.begin();
    setLoading(true);
    setListError(null);
    setAuthBlocked(false);
    try {
      const [uRes, cRes] = await Promise.all([
        listUnits(
          {
            dimension: dimensionFilter || undefined,
            lifecycleStatus: lifecycleFilter || undefined,
            limit: 100,
          },
          { ...clientOptions, signal: uToken.signal },
        ),
        listUnitConversions(
          {
            dimension: dimensionFilter || undefined,
            lifecycleStatus: lifecycleFilter || undefined,
            limit: 100,
          },
          { ...clientOptions, signal: cToken.signal },
        ),
      ]);
      if (!uToken.isCurrent() || !cToken.isCurrent()) {
        return;
      }
      setUnits(uRes.data.items);
      setConversions(cRes.data.items);
    } catch (err) {
      if (isAbortedError(err) || !uToken.isCurrent()) {
        return;
      }
      if (err instanceof TaxonomyApiError && err.apiCode === ApiErrorCode.Unauthorized) {
        setAuthBlocked(true);
      }
      setListError(formatTaxonomyErrorMessage(err));
      setUnits([]);
      setConversions([]);
    } finally {
      if (uToken.isCurrent()) {
        setLoading(false);
      }
    }
  }, [dimensionFilter, lifecycleFilter, clientOptions, contextKey]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function clearFeedback() {
    setFeedbackError(null);
    setSuccessMessage(null);
    setVersionConflict(false);
  }

  function openCreateUnit() {
    clearFeedback();
    setSelectedUnit(null);
    setUnitCode('');
    setUnitSymbol('');
    setUnitNameEn('');
    setUnitNameUr('');
    setUnitDimension(dimensionFilter || UnitDimension.Mass);
    setUnitIsBase(false);
    setUnitPrecision(3);
    setConfirmArchiveUnit(false);
    setShowHistory(false);
    setUnitFormOpen(true);
  }

  async function openEditUnit(unit: UnitRecord) {
    clearFeedback();
    setSelectedUnit(unit);
    setUnitCode(unit.code);
    setUnitSymbol(unit.symbol);
    setUnitNameEn(unit.nameEn);
    setUnitNameUr(unit.nameUr);
    setUnitDimension(unit.dimension);
    setUnitIsBase(unit.isBaseUnit);
    setUnitPrecision(unit.precisionDecimals);
    setConfirmArchiveUnit(false);
    setShowHistory(false);
    setUnitFormOpen(true);
    try {
      const latest = await getUnit(unit.id, clientOptions);
      setSelectedUnit(latest.data);
      setUnitSymbol(latest.data.symbol);
      setUnitNameEn(latest.data.nameEn);
      setUnitNameUr(latest.data.nameUr);
      setUnitPrecision(latest.data.precisionDecimals);
    } catch (err) {
      setFeedbackError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleReloadLatestUnit() {
    if (!selectedUnit) return;
    clearFeedback();
    try {
      const latest = await getUnit(selectedUnit.id, clientOptions);
      setSelectedUnit(latest.data);
      setUnitSymbol(latest.data.symbol);
      setUnitNameEn(latest.data.nameEn);
      setUnitNameUr(latest.data.nameUr);
      setUnitPrecision(latest.data.precisionDecimals);
      setSuccessMessage(`Reloaded unit ${latest.data.code} (v${latest.data.version}).`);
    } catch (err) {
      setFeedbackError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleUnitSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    clearFeedback();
    setSubmitting(true);
    try {
      if (!selectedUnit) {
        const normalizedCode = normalizeTaxonomyCode(unitCode, 'code');
        const created = await createUnit(
          {
            code: normalizedCode,
            symbol: unitSymbol.trim(),
            nameEn: unitNameEn.trim(),
            nameUr: unitNameUr.trim(),
            dimension: unitDimension,
            isBaseUnit: unitIsBase,
            precisionDecimals: unitPrecision,
          },
          generateIdempotencyKey(),
          clientOptions,
        );
        setSelectedUnit(created.data);
        setSuccessMessage(`Created unit ${created.data.code} (v${created.data.version}).`);
        void loadAll();
      } else {
        const updated = await updateUnit(
          selectedUnit.id,
          {
            expectedVersion: selectedUnit.version,
            symbol: unitSymbol.trim(),
            nameEn: unitNameEn.trim(),
            nameUr: unitNameUr.trim(),
            precisionDecimals: unitPrecision,
          },
          generateIdempotencyKey(),
          clientOptions,
        );
        setSelectedUnit(updated.data);
        setSuccessMessage(`Updated unit ${updated.data.code} (v${updated.data.version}).`);
        void loadAll();
      }
    } catch (err) {
      if (err instanceof TaxonomyError) {
        setFeedbackError(err.message);
      } else {
        if (err instanceof TaxonomyApiError && err.taxonomyCode === 'VERSION_CONFLICT') {
          setVersionConflict(true);
        }
        setFeedbackError(formatTaxonomyErrorMessage(err));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchiveUnit(reason: string) {
    if (!selectedUnit) return;
    setSubmitting(true);
    clearFeedback();
    try {
      const archived = await archiveUnit(
        selectedUnit.id,
        { expectedVersion: selectedUnit.version, reason },
        generateIdempotencyKey(),
        clientOptions,
      );
      setSelectedUnit(archived.data);
      setConfirmArchiveUnit(false);
      setSuccessMessage(`Archived unit ${archived.data.code} (v${archived.data.version}).`);
      void loadAll();
    } catch (err) {
      if (err instanceof TaxonomyApiError && err.taxonomyCode === 'VERSION_CONFLICT') {
        setVersionConflict(true);
      }
      setFeedbackError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateConversion(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    clearFeedback();
    const numCheck = validatePositiveIntegerString(convNumerator, 'Factor numerator');
    if (!numCheck.valid) {
      setFeedbackError(numCheck.message);
      return;
    }
    const denCheck = validatePositiveIntegerString(convDenominator, 'Factor denominator');
    if (!denCheck.valid) {
      setFeedbackError(denCheck.message);
      return;
    }
    if (!convFromId || !convToId) {
      setFeedbackError('Select both source and target units.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await createUnitConversion(
        {
          fromUnitId: convFromId,
          toUnitId: convToId,
          dimension: convDimension,
          factor: { numerator: numCheck.value, denominator: denCheck.value },
          effectiveFrom: convEffectiveFrom.trim(),
        },
        generateIdempotencyKey(),
        clientOptions,
      );
      setConvFormOpen(false);
      setConvNumerator('');
      setConvDenominator('1');
      setSuccessMessage(
        `Created conversion ${created.data.id} (${formatRationalDisplay(created.data.factor)}).`,
      );
      void loadAll();
    } catch (err) {
      setFeedbackError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLockConversion() {
    if (!pendingLockConv) return;
    setSubmitting(true);
    clearFeedback();
    try {
      const locked = await lockUnitConversion(
        pendingLockConv.id,
        { expectedVersion: pendingLockConv.version },
        generateIdempotencyKey(),
        clientOptions,
      );
      setPendingLockConv(null);
      setSuccessMessage(`Locked conversion ${locked.data.id} (v${locked.data.version}).`);
      void loadAll();
    } catch (err) {
      setFeedbackError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchiveConversion(reason: string) {
    if (!pendingArchiveConv) return;
    setSubmitting(true);
    clearFeedback();
    try {
      const archived = await archiveUnitConversion(
        pendingArchiveConv.id,
        { expectedVersion: pendingArchiveConv.version, reason },
        generateIdempotencyKey(),
        clientOptions,
      );
      setPendingArchiveConv(null);
      setSuccessMessage(`Archived conversion ${archived.data.id} (v${archived.data.version}).`);
      void loadAll();
    } catch (err) {
      setFeedbackError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRunConversion(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    clearFeedback();
    setCalcResult(null);
    if (!calcFromId || !calcToId) {
      setFeedbackError('Select both source and target units for conversion.');
      return;
    }

    const payload = {
      fromUnitId: calcFromId,
      toUnitId: calcToId,
      ...(calcQtyMode === 'decimal'
        ? { quantityDecimal: calcQty }
        : { quantityScaled: calcQty }),
      roundingMode: calcRounding,
    };

    const historicalIds = calcHistoricalIds
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const token = calcGuardRef.current.begin();
    setCalcLoading(true);
    try {
      const result =
        historicalIds.length > 0
          ? await reconstructHistoricalUnitConversion(
              { ...payload, conversionIds: historicalIds },
              { ...clientOptions, signal: token.signal },
            )
          : await convertUnitQuantity(payload, { ...clientOptions, signal: token.signal });
      if (!token.isCurrent()) {
        return;
      }
      setCalcResult(result.data);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) {
        return;
      }
      setFeedbackError(formatTaxonomyErrorMessage(err));
    } finally {
      if (token.isCurrent()) {
        setCalcLoading(false);
      }
    }
  }

  async function viewHistory(kind: 'unit' | 'conversion', id: string, label: string) {
    setHistoryTitle(`Audit history — ${label}`);
    setShowHistory(true);
    setHistoryLoading(true);
    setHistoryError(null);
    const token = historyGuardRef.current.begin();
    try {
      const res =
        kind === 'unit'
          ? await getUnitHistory(id, { ...clientOptions, signal: token.signal })
          : await getUnitConversionHistory(id, { ...clientOptions, signal: token.signal });
      if (!token.isCurrent()) return;
      setHistoryEntries(res.data);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) return;
      setHistoryError(formatTaxonomyErrorMessage(err));
    } finally {
      if (token.isCurrent()) {
        setHistoryLoading(false);
      }
    }
  }

  function formatUnitRef(id: string): string {
    const unit = unitMap.get(id);
    return unit ? `${unit.code} (${unit.symbol})` : id;
  }

  if (authBlocked) {
    return (
      <TaxonomyAuthBlockedBanner
        message={listError ?? 'Authentication required.'}
        onRetry={() => void loadAll()}
      />
    );
  }

  const isSelectedUnitArchived =
    selectedUnit?.lifecycleStatus === TaxonomyLifecycleStatus.Archived;

  return (
    <div className="space-y-4">
      <TaxonomyFeedbackBanner
        successMessage={successMessage}
        errorMessage={feedbackError ?? listError}
        versionConflict={versionConflict}
        onReloadLatest={() => void handleReloadLatestUnit()}
      />

      {pendingClosePrompt && (
        <UnsavedChangesBanner
          onDiscard={() => {
            setPendingClosePrompt(false);
            setUnitFormOpen(false);
            setConvFormOpen(false);
            setSelectedUnit(null);
          }}
          onKeepEditing={() => setPendingClosePrompt(false)}
        />
      )}

      <div className="border border-slate-200 bg-white rounded-lg p-4 flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {(['units', 'conversions', 'calculator'] as const).map((view) => (
            <button
              key={view}
              type="button"
              onClick={() => {
                setSubView(view);
                setShowHistory(false);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                subView === view
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {view === 'units'
                ? `Units (${units.length})`
                : view === 'conversions'
                  ? `Conversions (${conversions.length})`
                  : 'Exact Converter'}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label>
            <span className="sr-only">Filter by dimension</span>
            <select
              value={dimensionFilter}
              onChange={(e) => setDimensionFilter(e.target.value as UnitDimension | '')}
              className="px-3 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md"
            >
              <option value="">All dimensions</option>
              {Object.values(UnitDimension).map((dim) => (
                <option key={dim} value={dim}>
                  {formatDimensionLabel(dim)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">Filter by lifecycle status</span>
            <select
              value={lifecycleFilter}
              onChange={(e) => setLifecycleFilter(e.target.value as TaxonomyLifecycleStatus | '')}
              className="px-3 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md"
            >
              <option value="">All statuses</option>
              <option value={TaxonomyLifecycleStatus.Active}>Active</option>
              <option value={TaxonomyLifecycleStatus.Archived}>Archived</option>
            </select>
          </label>
          {subView === 'units' && (
            <button
              type="button"
              onClick={openCreateUnit}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>New Unit</span>
            </button>
          )}
          {subView === 'conversions' && (
            <button
              type="button"
              onClick={() => {
                clearFeedback();
                setConvFormOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>New Conversion</span>
            </button>
          )}
        </div>
      </div>

      {subView === 'units' && unitFormOpen && (
        <form
          onSubmit={(e) => void handleUnitSubmit(e)}
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
            <h2 className="text-sm font-semibold text-slate-900">
              {selectedUnit ? `Edit unit ${selectedUnit.code}` : 'Create measurement unit'}
            </h2>
            {selectedUnit && (
              <span className="text-xs font-mono text-slate-500">
                v{selectedUnit.version} · {formatTaxonomyLifecycleLabel(selectedUnit.lifecycleStatus)}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Unit code</span>
              <input
                type="text"
                required
                disabled={Boolean(selectedUnit) || submitting}
                value={unitCode}
                onChange={(e) => setUnitCode(e.target.value)}
                placeholder="KG"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50 disabled:text-slate-500"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Symbol</span>
              <input
                type="text"
                required
                disabled={isSelectedUnitArchived || submitting}
                value={unitSymbol}
                onChange={(e) => setUnitSymbol(e.target.value)}
                placeholder="kg"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Dimension</span>
              <select
                disabled={Boolean(selectedUnit) || submitting}
                value={unitDimension}
                onChange={(e) => setUnitDimension(e.target.value as UnitDimension)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
              >
                {Object.values(UnitDimension).map((dim) => (
                  <option key={dim} value={dim}>
                    {formatDimensionLabel(dim)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Name (English)</span>
              <input
                type="text"
                required
                disabled={isSelectedUnitArchived || submitting}
                value={unitNameEn}
                onChange={(e) => setUnitNameEn(e.target.value)}
                placeholder="Kilogram"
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
                disabled={isSelectedUnitArchived || submitting}
                value={unitNameUr}
                onChange={(e) => setUnitNameUr(e.target.value)}
                placeholder="کلوگرام"
                className="w-full px-3 py-2 text-sm text-right bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Precision decimals</span>
              <select
                disabled={isSelectedUnitArchived || submitting}
                value={unitPrecision}
                onChange={(e) => setUnitPrecision(Number(e.target.value) as 0 | 1 | 2 | 3)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
              >
                <option value={0}>0</option>
                <option value={1}>1</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
              </select>
            </label>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              disabled={Boolean(selectedUnit) || submitting}
              checked={unitIsBase}
              onChange={(e) => setUnitIsBase(e.target.checked)}
            />
            <span>Dimension base unit (exactly one active base unit per tenant &amp; dimension)</span>
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (unitDirty) setPendingClosePrompt(true);
                  else {
                    setUnitFormOpen(false);
                    setSelectedUnit(null);
                  }
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
              >
                Close
              </button>
              {selectedUnit && (
                <button
                  type="button"
                  onClick={() => void viewHistory('unit', selectedUnit.id, selectedUnit.code)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                >
                  View History
                </button>
              )}
            </div>
            {!isSelectedUnitArchived && (
              <div className="flex items-center gap-2">
                {selectedUnit && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setConfirmArchiveUnit(true)}
                    className="px-3 py-1.5 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md cursor-pointer"
                  >
                    Archive Unit
                  </button>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'Saving…' : selectedUnit ? 'Save Unit' : 'Create Unit'}
                </button>
              </div>
            )}
          </div>
        </form>
      )}

      {confirmArchiveUnit && selectedUnit && (
        <InlineConfirmPanel
          title={`Archive unit ${selectedUnit.code}`}
          description="Non-destructive archival. Blocked if active conversions or packaging configurations still reference this unit."
          confirmLabel="Confirm Archive"
          requireReason
          submitting={submitting}
          onConfirm={handleArchiveUnit}
          onCancel={() => setConfirmArchiveUnit(false)}
        />
      )}

      {subView === 'units' && (
        <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4">Code / Symbol</th>
                <th className="py-2.5 px-4">Name (EN / UR)</th>
                <th className="py-2.5 px-4">Dimension</th>
                <th className="py-2.5 px-4">Base Unit</th>
                <th className="py-2.5 px-4">Precision</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {loading && units.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 px-4 text-center text-xs text-slate-500">
                    Loading measurement units…
                  </td>
                </tr>
              ) : units.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 px-4 text-center text-xs text-slate-500">
                    No measurement units defined yet.
                  </td>
                </tr>
              ) : (
                units.map((unit) => (
                  <tr key={unit.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono text-xs text-slate-900 whitespace-nowrap">
                      {unit.code} ({unit.symbol})
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{unit.nameEn}</div>
                      <div dir="rtl" lang="ur" className="text-xs text-slate-600 text-right">
                        {unit.nameUr}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                      {formatDimensionLabel(unit.dimension)}
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-slate-800 whitespace-nowrap">
                      {unit.isBaseUnit ? 'Base unit' : 'Derived'}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600">
                      {unit.precisionDecimals} dp
                    </td>
                    <td
                      className={`py-3 px-4 text-xs font-medium ${getTaxonomyLifecycleClass(
                        unit.lifecycleStatus,
                      )}`}
                    >
                      {formatTaxonomyLifecycleLabel(unit.lifecycleStatus)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => void openEditUnit(unit)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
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
      )}

      {subView === 'conversions' && convFormOpen && (
        <form
          onSubmit={(e) => void handleCreateConversion(e)}
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
        >
          <h2 className="text-sm font-semibold text-slate-900">
            Create exact direct-to-base conversion
          </h2>
          <p className="text-xs text-slate-600">
            Conversion factors are strictly positive BigInt rational strings (numerator / denominator)
            with GCD reduction and zero floating-point math.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Dimension</span>
              <select
                value={convDimension}
                onChange={(e) => setConvDimension(e.target.value as UnitDimension)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              >
                {Object.values(UnitDimension).map((dim) => (
                  <option key={dim} value={dim}>
                    {formatDimensionLabel(dim)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">From unit</span>
              <select
                required
                value={convFromId}
                onChange={(e) => setConvFromId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              >
                <option value="">Select source unit</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} ({formatDimensionLabel(u.dimension)})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">To unit</span>
              <select
                required
                value={convToId}
                onChange={(e) => setConvToId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              >
                <option value="">Select target unit</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} ({formatDimensionLabel(u.dimension)})
                    {u.isBaseUnit ? ' [Base]' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Factor numerator (integer string)</span>
              <input
                type="text"
                inputMode="numeric"
                required
                value={convNumerator}
                onChange={(e) => setConvNumerator(e.target.value)}
                placeholder="1000"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Factor denominator (integer string)</span>
              <input
                type="text"
                inputMode="numeric"
                required
                value={convDenominator}
                onChange={(e) => setConvDenominator(e.target.value)}
                placeholder="1"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Effective from (ISO-8601)</span>
              <input
                type="text"
                required
                value={convEffectiveFrom}
                onChange={(e) => setConvEffectiveFrom(e.target.value)}
                placeholder="2026-01-01T00:00:00Z"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => {
                if (convDirty) setPendingClosePrompt(true);
                else setConvFormOpen(false);
              }}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Creating…' : 'Create Conversion'}
            </button>
          </div>
        </form>
      )}

      {pendingLockConv && (
        <InlineConfirmPanel
          title={`Lock conversion ${pendingLockConv.id}`}
          description="One-way permanent lock. Locked conversions can never be unlocked or modified."
          confirmLabel="Confirm Lock"
          requireReason={false}
          submitting={submitting}
          onConfirm={() => void handleLockConversion()}
          onCancel={() => setPendingLockConv(null)}
        />
      )}

      {pendingArchiveConv && (
        <InlineConfirmPanel
          title={`Archive conversion ${pendingArchiveConv.id}`}
          description="Archives this conversion non-destructively. Historical reconstruction remains supported via its immutable ID."
          confirmLabel="Confirm Archive"
          requireReason
          submitting={submitting}
          onConfirm={handleArchiveConversion}
          onCancel={() => setPendingArchiveConv(null)}
        />
      )}

      {subView === 'conversions' && (
        <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4">Pair</th>
                <th className="py-2.5 px-4">Dimension</th>
                <th className="py-2.5 px-4">Exact Ratio (num / den)</th>
                <th className="py-2.5 px-4">Effective From</th>
                <th className="py-2.5 px-4">Lock / Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {conversions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                    No unit conversions defined yet.
                  </td>
                </tr>
              ) : (
                conversions.map((conv) => (
                  <tr key={conv.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono text-slate-900 whitespace-nowrap">
                      {formatUnitRef(conv.fromUnitId)} → {formatUnitRef(conv.toUnitId)}
                    </td>
                    <td className="py-3 px-4 text-slate-700">{formatDimensionLabel(conv.dimension)}</td>
                    <td className="py-3 px-4 font-mono text-slate-900 whitespace-nowrap">
                      {formatRationalDisplay(conv.factor)}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                      {conv.effectiveFrom}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className={getTaxonomyLifecycleClass(conv.lifecycleStatus)}>
                        {formatTaxonomyLifecycleLabel(conv.lifecycleStatus)}
                      </span>
                      {conv.isLocked && (
                        <span className="ml-2 inline-flex items-center gap-1 text-slate-700 font-medium">
                          <Lock className="w-3 h-3" aria-hidden="true" />
                          Locked
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => void viewHistory('conversion', conv.id, conv.id)}
                        className="px-2.5 py-1 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                      >
                        History
                      </button>
                      {!conv.isLocked && (
                        <button
                          type="button"
                          onClick={() => setPendingLockConv(conv)}
                          className="px-2.5 py-1 text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                        >
                          Lock
                        </button>
                      )}
                      {conv.lifecycleStatus === TaxonomyLifecycleStatus.Active && (
                        <button
                          type="button"
                          onClick={() => setPendingArchiveConv(conv)}
                          className="px-2.5 py-1 text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded cursor-pointer"
                        >
                          Archive
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {subView === 'calculator' && (
        <div className="border border-slate-200 bg-white rounded-lg p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Calculator className="w-4 h-4 text-slate-600" aria-hidden="true" />
              <span>Exact rational conversion &amp; historical reconstruction</span>
            </h2>
            <p className="text-xs text-slate-600">
              All calculations run server-side using exact BigInt rationals (QUANTITY_SCALE = 1000)
              with a single final rounding step. Cross-dimension conversions are rejected.
            </p>
          </div>

          <form onSubmit={(e) => void handleRunConversion(e)} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">From unit</span>
                <select
                  required
                  value={calcFromId}
                  onChange={(e) => setCalcFromId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="">Select unit</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} ({formatDimensionLabel(u.dimension)})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">To unit</span>
                <select
                  required
                  value={calcToId}
                  onChange={(e) => setCalcToId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="">Select unit</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} ({formatDimensionLabel(u.dimension)})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  Quantity ({calcQtyMode === 'decimal' ? 'decimal, max 3 dp' : 'scaled integer ×1000'})
                </span>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={calcQty}
                    onChange={(e) => setCalcQty(e.target.value)}
                    className="flex-1 min-w-0 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md"
                  />
                  <select
                    aria-label="Quantity input mode"
                    value={calcQtyMode}
                    onChange={(e) => setCalcQtyMode(e.target.value as 'decimal' | 'scaled')}
                    className="px-2 py-2 text-xs bg-slate-50 border border-slate-300 rounded-md"
                  >
                    <option value="decimal">Dec</option>
                    <option value="scaled">Scaled</option>
                  </select>
                </div>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Rounding mode</span>
                <select
                  value={calcRounding}
                  onChange={(e) => setCalcRounding(e.target.value as RoundingMode)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {Object.values(RoundingMode).map((mode) => (
                    <option key={mode} value={mode}>
                      {formatRoundingModeLabel(mode)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">
                Historical conversion IDs (optional, comma-separated for /reconstruct)
              </span>
              <input
                type="text"
                value={calcHistoricalIds}
                onChange={(e) => setCalcHistoricalIds(e.target.value)}
                placeholder="Leave blank for active conversions, or paste conversion IDs"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md"
              />
            </label>

            <button
              type="submit"
              disabled={calcLoading}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
            >
              {calcLoading ? 'Calculating…' : 'Calculate Exact Conversion'}
            </button>
          </form>

          {calcResult && (
            <div
              role="status"
              className="border border-emerald-200 bg-emerald-50/60 rounded-md p-4 space-y-2 text-xs"
            >
              <div className="font-semibold text-emerald-950">
                Result: <span className="font-mono">{calcResult.outputDecimal}</span>{' '}
                (scaled: <span className="font-mono">{calcResult.outputQuantity}</span>)
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-emerald-900">
                <div>
                  <dt className="text-emerald-700">Dimension</dt>
                  <dd className="font-medium">{formatDimensionLabel(calcResult.dimension)}</dd>
                </div>
                <div>
                  <dt className="text-emerald-700">Combined exact factor</dt>
                  <dd className="font-mono">{formatRationalDisplay(calcResult.combinedFactor)}</dd>
                </div>
                <div>
                  <dt className="text-emerald-700">Rounding mode</dt>
                  <dd className="font-mono">{calcResult.roundingMode}</dd>
                </div>
                <div>
                  <dt className="text-emerald-700">Applied conversions</dt>
                  <dd className="font-mono">{calcResult.appliedConversions.length}</dd>
                </div>
              </dl>
            </div>
          )}
        </div>
      )}

      {showHistory && (
        <TaxonomyHistorySection
          title={historyTitle}
          entries={historyEntries}
          loading={historyLoading}
          error={historyError}
        />
      )}
    </div>
  );
}
