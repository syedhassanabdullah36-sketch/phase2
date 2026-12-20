/**
 * Read-only Batch Balances, Traceability, Reconciliation, FEFO Allocation
 * Preview & Expiry Lifecycle Intelligence panel (P3.4.8).
 *
 * Guarantees:
 * - Zero authoritative browser calculations: balances, availability, FEFO
 *   receipt-sequence tie-breaking, expiry evaluations, and staleness flags
 *   render strictly from P3.4.7 server responses.
 * - Preserves exact BigInt quantity strings (QUANTITY_SCALE = 1000) and exact
 *   batch/product identifiers verbatim (`dir="ltr"`).
 * - Never invents business dates, timezones, expiry boundary policies,
 *   expiry-tracking flags, policy versions, or near-expiry thresholds.
 * - FEFO is planning-only (no stock reservation, no auto-issue execution).
 * - Reconciliation is read-only (no repair/rebuild controls).
 * - Quarantine/release & AvailabilityTransfer remain visibly blocked (HTTP 501).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import {
  ExpiryBoundaryPolicy,
  type ProductBatchRecord,
} from '../../shared/index.ts';
import {
  InventoryApiError,
  RequestGuard,
  evaluateBatchExpiryPreview,
  formatInventoryErrorMessage,
  formatScaledInventoryQuantity,
  getBatchBalance,
  getBatchMovements,
  getBatchReconciliation,
  getBatchRecord,
  getProductBatchReconciliation,
  getProductExpiryIntelligence,
  isInventoryAbortedError,
  listProductBatchBalances,
  listProductBatches,
  parsePositiveDecimalToScaledString,
  planFefoAllocationPreview,
  validateBusinessDateInput,
  type AggregateProductBatchReconciliationReportDto,
  type BatchExpiryEvaluationDto,
  type BatchLegsResponseDto,
  type BatchReconciliationReportDto,
  type ExpiryEvaluationPolicyDto,
  type ExpiryIntelligenceResponseDto,
  type ExplicitBusinessTimeDto,
  type FefoAllocationPlanDto,
  type InventoryClientOptions,
  type ProjectedBatchBalanceDto,
  type TenantScopedCache,
} from '../../services/inventoryClient.ts';
import {
  BlockedBatchMutationsNotice,
  InventoryInlineError,
  formatBatchExclusionReasonLabel,
  formatBatchLifecycleStatusLabel,
  formatBatchReconciliationCodeLabel,
  formatBucketLabel,
  formatDataQualityReasonLabel,
  formatDirectionLabel,
  formatExpiryClassificationLabel,
  formatQtyPair,
} from './inventoryUiHelpers.tsx';

export interface InventoryBatchesPanelProps {
  contextKey: string;
  clientOptions?: InventoryClientOptions;
  refreshSignal: number;
  initialProductId?: string;
  cache: TenantScopedCache<unknown>;
  onAuthFailure: (err: InventoryApiError) => void;
  onRefreshRequested: () => void;
}

interface BatchOverviewSnapshot {
  readonly productId: string;
  readonly batches: readonly ProductBatchRecord[];
  readonly balancesByBatchId: Readonly<Record<string, ProjectedBatchBalanceDto>>;
  readonly batchBalanceTotal: number;
}

interface BatchDetailSnapshot {
  readonly batch: ProductBatchRecord;
  readonly balance: ProjectedBatchBalanceDto | null;
  readonly balanceMissing: boolean;
  readonly movements: BatchLegsResponseDto;
  readonly reconciliation: BatchReconciliationReportDto;
}

type BusinessTimeMode = 'date' | 'instant_tz';

export function InventoryBatchesPanel({
  contextKey,
  clientOptions,
  refreshSignal,
  initialProductId = '',
  cache,
  onAuthFailure,
  onRefreshRequested,
}: InventoryBatchesPanelProps) {
  const [productIdInput, setProductIdInput] = useState(initialProductId);
  const [activeProductId, setActiveProductId] = useState(initialProductId.trim());
  const [lookupValidationError, setLookupValidationError] = useState<string | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewError, setOverviewError] = useState<{ message: string; code?: string } | null>(null);
  const [overview, setOverview] = useState<BatchOverviewSnapshot | null>(null);

  // Selected batch traceability & reconciliation
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<{ message: string; code?: string } | null>(null);
  const [batchDetail, setBatchDetail] = useState<BatchDetailSnapshot | null>(null);

  // Aggregate product-level batch reconciliation
  const [loadingAggRecon, setLoadingAggRecon] = useState(false);
  const [aggReconError, setAggReconError] = useState<{ message: string; code?: string } | null>(null);
  const [aggRecon, setAggRecon] = useState<AggregateProductBatchReconciliationReportDto | null>(null);

  // Shared explicit evaluation date/time inputs (NO implicit UTC/local clock fallback)
  const [timeMode, setTimeMode] = useState<BusinessTimeMode>('date');
  const [businessDateInput, setBusinessDateInput] = useState('');
  const [instantIsoInput, setInstantIsoInput] = useState('');
  const [timezoneInput, setTimezoneInput] = useState('');

  // FEFO Planning Preview (strictly read-only, zero defaults invented)
  const [fefoQtyInput, setFefoQtyInput] = useState('');
  const [fefoBaseUnitInput, setFefoBaseUnitInput] = useState('');
  const [fefoBoundary, setFefoBoundary] = useState<'' | ExpiryBoundaryPolicy>('');
  const [fefoExpiryRequired, setFefoExpiryRequired] = useState<'' | 'true' | 'false'>('');
  const [fefoValidationError, setFefoValidationError] = useState<string | null>(null);
  const [fefoLoading, setFefoLoading] = useState(false);
  const [fefoError, setFefoError] = useState<{ message: string; code?: string } | null>(null);
  const [fefoPlan, setFefoPlan] = useState<FefoAllocationPlanDto | null>(null);

  // Expiry Intelligence & Single-Batch Evaluation (zero threshold invented)
  const [expiryPolicyVersion, setExpiryPolicyVersion] = useState('');
  const [expiryBoundary, setExpiryBoundary] = useState<'' | ExpiryBoundaryPolicy>('');
  const [expiryTrackingRequired, setExpiryTrackingRequired] = useState<'' | 'true' | 'false'>('');
  const [nearExpiryDaysInput, setNearExpiryDaysInput] = useState('');
  const [expiryValidationError, setExpiryValidationError] = useState<string | null>(null);
  const [expiryLoading, setExpiryLoading] = useState(false);
  const [expiryError, setExpiryError] = useState<{ message: string; code?: string } | null>(null);
  const [expiryReport, setExpiryReport] = useState<ExpiryIntelligenceResponseDto | null>(null);

  const [singleEvalLoading, setSingleEvalLoading] = useState(false);
  const [singleEvalError, setSingleEvalError] = useState<{ message: string; code?: string } | null>(null);
  const [singleEval, setSingleEval] = useState<BatchExpiryEvaluationDto | null>(null);

  const overviewGuardRef = useRef(new RequestGuard());
  const detailGuardRef = useRef(new RequestGuard());
  const aggReconGuardRef = useRef(new RequestGuard());
  const fefoGuardRef = useRef(new RequestGuard());
  const expiryGuardRef = useRef(new RequestGuard());
  const singleEvalGuardRef = useRef(new RequestGuard());

  // Purge all tenant-scoped batch views and abort in-flight requests on context switch.
  useEffect(() => {
    overviewGuardRef.current.reset();
    detailGuardRef.current.reset();
    aggReconGuardRef.current.reset();
    fefoGuardRef.current.reset();
    expiryGuardRef.current.reset();
    singleEvalGuardRef.current.reset();

    setProductIdInput(initialProductId);
    setActiveProductId(initialProductId.trim());
    setLookupValidationError(null);
    setLoadingOverview(false);
    setOverviewError(null);
    setOverview(null);
    setSelectedBatchId(null);
    setBatchDetail(null);
    setDetailError(null);
    setAggRecon(null);
    setAggReconError(null);
    setFefoPlan(null);
    setFefoError(null);
    setFefoValidationError(null);
    setExpiryReport(null);
    setExpiryError(null);
    setExpiryValidationError(null);
    setSingleEval(null);
    setSingleEvalError(null);
  }, [contextKey, initialProductId]);

  useEffect(
    () => () => {
      overviewGuardRef.current.reset();
      detailGuardRef.current.reset();
      aggReconGuardRef.current.reset();
      fefoGuardRef.current.reset();
      expiryGuardRef.current.reset();
      singleEvalGuardRef.current.reset();
    },
    [],
  );

  function resolveExplicitBusinessTimeInput():
    | {
        readonly valid: true;
        readonly businessDate?: string;
        readonly businessTime?: ExplicitBusinessTimeDto;
      }
    | { readonly valid: false; readonly message: string } {
    if (timeMode === 'date') {
      if (businessDateInput.trim().length === 0) {
        return {
          valid: false,
          message:
            'Enter an explicit business date (YYYY-MM-DD). No machine clock or UTC fallback is used.',
        };
      }
      const checked = validateBusinessDateInput(businessDateInput, 'Business date');
      if (!checked.valid) {
        return { valid: false, message: checked.message };
      }
      return { valid: true, businessDate: checked.date };
    }

    const instantIso = instantIsoInput.trim();
    const timezone = timezoneInput.trim();
    if (instantIso.length === 0 || timezone.length === 0) {
      return {
        valid: false,
        message:
          'Both explicit ISO-8601 instant and IANA business timezone are required (no UTC/local fallback).',
      };
    }
    return {
      valid: true,
      businessTime: { instantIso, timezone },
    };
  }

  const loadOverview = useCallback(
    async (rawProductId: string, bypassCache: boolean) => {
      const pid = rawProductId.trim();
      if (pid.length === 0) {
        setLookupValidationError('Enter a product ID to inspect batches, balances, FEFO preview, and expiry.');
        return;
      }

      setLookupValidationError(null);
      setOverviewError(null);

      const cacheKey = `batch-overview:${pid}`;
      if (!bypassCache) {
        const cached = cache.get(contextKey, cacheKey) as BatchOverviewSnapshot | undefined;
        if (cached) {
          setOverview(cached);
          setActiveProductId(pid);
          return;
        }
      }

      const token = overviewGuardRef.current.begin();
      setLoadingOverview(true);
      setActiveProductId(pid);
      setSelectedBatchId(null);
      setBatchDetail(null);
      setAggRecon(null);
      setFefoPlan(null);
      setExpiryReport(null);
      setSingleEval(null);

      const reqOpts: InventoryClientOptions = { ...clientOptions, signal: token.signal };

      try {
        const [batchesRes, balancesRes] = await Promise.all([
          listProductBatches(pid, reqOpts),
          listProductBatchBalances(pid, reqOpts),
        ]);

        if (!token.isCurrent()) return;

        const map: Record<string, ProjectedBatchBalanceDto> = {};
        for (const bal of balancesRes.data.items) {
          map[bal.batchId] = bal;
        }

        const next: BatchOverviewSnapshot = {
          productId: batchesRes.data.productId,
          batches: batchesRes.data.items,
          balancesByBatchId: map,
          batchBalanceTotal: balancesRes.data.total,
        };
        cache.set(contextKey, cacheKey, next);
        setOverview(next);
      } catch (err) {
        if (isInventoryAbortedError(err) || !token.isCurrent()) return;
        if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
          onAuthFailure(err);
          return;
        }
        setOverviewError({
          message: formatInventoryErrorMessage(err),
          code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
        });
      } finally {
        if (token.isCurrent()) {
          setLoadingOverview(false);
        }
      }
    },
    [cache, clientOptions, contextKey, onAuthFailure],
  );

  const loadBatchDetail = useCallback(
    async (batchId: string, productId: string) => {
      const token = detailGuardRef.current.begin();
      setSelectedBatchId(batchId);
      setLoadingDetail(true);
      setDetailError(null);
      setSingleEval(null);
      setSingleEvalError(null);

      const reqOpts: InventoryClientOptions = { ...clientOptions, signal: token.signal };

      try {
        const [batchRes, balanceOutcome, movRes, reconRes] = await Promise.all([
          getBatchRecord(batchId, reqOpts),
          getBatchBalance(batchId, productId, reqOpts)
            .then((res) => ({ missing: false as const, data: res.data }))
            .catch((err) => {
              if (err instanceof InventoryApiError && err.statusCode === 404) {
                return { missing: true as const, data: null };
              }
              throw err;
            }),
          getBatchMovements(batchId, reqOpts),
          getBatchReconciliation(batchId, productId, reqOpts),
        ]);

        if (!token.isCurrent()) return;

        setBatchDetail({
          batch: batchRes.data,
          balance: balanceOutcome.data,
          balanceMissing: balanceOutcome.missing,
          movements: movRes.data,
          reconciliation: reconRes.data,
        });
      } catch (err) {
        if (isInventoryAbortedError(err) || !token.isCurrent()) return;
        if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
          onAuthFailure(err);
          return;
        }
        setDetailError({
          message: formatInventoryErrorMessage(err),
          code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
        });
      } finally {
        if (token.isCurrent()) setLoadingDetail(false);
      }
    },
    [clientOptions, onAuthFailure],
  );

  const loadAggregateReconciliation = useCallback(
    async (productId: string) => {
      const token = aggReconGuardRef.current.begin();
      setLoadingAggRecon(true);
      setAggReconError(null);
      try {
        const res = await getProductBatchReconciliation(productId, {
          ...clientOptions,
          signal: token.signal,
        });
        if (!token.isCurrent()) return;
        setAggRecon(res.data);
      } catch (err) {
        if (isInventoryAbortedError(err) || !token.isCurrent()) return;
        if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
          onAuthFailure(err);
          return;
        }
        setAggReconError({
          message: formatInventoryErrorMessage(err),
          code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
        });
      } finally {
        if (token.isCurrent()) setLoadingAggRecon(false);
      }
    },
    [clientOptions, onAuthFailure],
  );

  // Re-fetch active product overview on parent refresh signal (e.g. after mutation).
  useEffect(() => {
    if (refreshSignal > 0 && activeProductId.length > 0) {
      void loadOverview(activeProductId, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  async function handleFefoSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeProductId) {
      setFefoValidationError('Inspect a product ID above before generating a FEFO plan preview.');
      return;
    }
    const qtyRes = parsePositiveDecimalToScaledString(fefoQtyInput);
    if (!qtyRes.valid) {
      setFefoValidationError(qtyRes.message);
      return;
    }
    const timeRes = resolveExplicitBusinessTimeInput();
    if (!timeRes.valid) {
      setFefoValidationError(timeRes.message);
      return;
    }
    if (fefoBoundary === '') {
      setFefoValidationError('Select an explicit expiry boundary policy (no default is invented).');
      return;
    }
    if (fefoExpiryRequired === '') {
      setFefoValidationError('Select whether expiry tracking is required for this preview (Policy #1 remains unresolved).');
      return;
    }

    setFefoValidationError(null);
    setFefoError(null);
    const token = fefoGuardRef.current.begin();
    setFefoLoading(true);

    try {
      const res = await planFefoAllocationPreview(
        {
          productId: activeProductId,
          requestedQuantity: qtyRes.scaled,
          ...(fefoBaseUnitInput.trim().length > 0 ? { baseUnitId: fefoBaseUnitInput.trim() } : {}),
          ...(timeRes.businessDate ? { businessDate: timeRes.businessDate } : {}),
          ...(timeRes.businessTime ? { businessTime: timeRes.businessTime } : {}),
          policy: {
            expiryBoundaryPolicy: fefoBoundary,
            expiryTrackingRequired: fefoExpiryRequired === 'true',
          },
        },
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) return;
      setFefoPlan(res.data);
    } catch (err) {
      if (isInventoryAbortedError(err) || !token.isCurrent()) return;
      if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
        onAuthFailure(err);
        return;
      }
      setFefoError({
        message: formatInventoryErrorMessage(err),
        code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
      });
    } finally {
      if (token.isCurrent()) setFefoLoading(false);
    }
  }

  function parseExpiryPolicyInputs():
    | { readonly valid: true; readonly policy: ExpiryEvaluationPolicyDto }
    | { readonly valid: false; readonly message: string } {
    const version = expiryPolicyVersion.trim();
    if (version.length === 0) {
      return { valid: false, message: 'Enter an explicit policyVersion label for evaluation reproducibility.' };
    }
    if (expiryBoundary === '') {
      return { valid: false, message: 'Select an explicit expiry boundary policy (on_or_after or after).' };
    }
    if (expiryTrackingRequired === '') {
      return { valid: false, message: 'Select whether expiry tracking is required (Policy #1 remains unresolved).' };
    }
    let threshold: number | null = null;
    const rawThreshold = nearExpiryDaysInput.trim();
    if (rawThreshold.length > 0) {
      if (!/^\d+$/.test(rawThreshold)) {
        return {
          valid: false,
          message: 'Near-expiry warning threshold must be blank (unconfigured / null) or a non-negative integer.',
        };
      }
      threshold = Number.parseInt(rawThreshold, 10);
      if (!Number.isSafeInteger(threshold) || threshold < 0) {
        return {
          valid: false,
          message: 'Near-expiry warning threshold must be a non-negative integer.',
        };
      }
    }
    return {
      valid: true,
      policy: {
        policyVersion: version,
        expiryBoundaryPolicy: expiryBoundary,
        expiryTrackingRequired: expiryTrackingRequired === 'true',
        nearExpiryThresholdDays: threshold,
      },
    };
  }

  async function handleExpiryIntelligenceSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeProductId) {
      setExpiryValidationError('Inspect a product ID above before running expiry intelligence.');
      return;
    }
    const timeRes = resolveExplicitBusinessTimeInput();
    if (!timeRes.valid) {
      setExpiryValidationError(timeRes.message);
      return;
    }
    const policyRes = parseExpiryPolicyInputs();
    if (!policyRes.valid) {
      setExpiryValidationError(policyRes.message);
      return;
    }

    setExpiryValidationError(null);
    setExpiryError(null);
    const token = expiryGuardRef.current.begin();
    setExpiryLoading(true);

    try {
      const res = await getProductExpiryIntelligence(
        {
          productId: activeProductId,
          ...(timeRes.businessDate ? { businessDate: timeRes.businessDate } : {}),
          ...(timeRes.businessTime ? { businessTime: timeRes.businessTime } : {}),
          policy: policyRes.policy,
        },
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) return;
      setExpiryReport(res.data);
    } catch (err) {
      if (isInventoryAbortedError(err) || !token.isCurrent()) return;
      if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
        onAuthFailure(err);
        return;
      }
      setExpiryError({
        message: formatInventoryErrorMessage(err),
        code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
      });
    } finally {
      if (token.isCurrent()) setExpiryLoading(false);
    }
  }

  async function handleSingleBatchEvaluate(batchId: string) {
    if (!activeProductId) return;
    const timeRes = resolveExplicitBusinessTimeInput();
    if (!timeRes.valid) {
      setSingleEvalError({ message: timeRes.message });
      return;
    }
    const policyRes = parseExpiryPolicyInputs();
    if (!policyRes.valid) {
      setSingleEvalError({ message: policyRes.message });
      return;
    }

    setSingleEvalError(null);
    const token = singleEvalGuardRef.current.begin();
    setSingleEvalLoading(true);
    try {
      const res = await evaluateBatchExpiryPreview(
        {
          productId: activeProductId,
          batchId,
          ...(timeRes.businessDate ? { businessDate: timeRes.businessDate } : {}),
          ...(timeRes.businessTime ? { businessTime: timeRes.businessTime } : {}),
          policy: policyRes.policy,
        },
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) return;
      setSingleEval(res.data);
    } catch (err) {
      if (isInventoryAbortedError(err) || !token.isCurrent()) return;
      if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
        onAuthFailure(err);
        return;
      }
      setSingleEvalError({
        message: formatInventoryErrorMessage(err),
        code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
      });
    } finally {
      if (token.isCurrent()) setSingleEvalLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Unresolved policy notice */}
      <div className="border border-amber-200 bg-amber-50/70 rounded-md px-4 py-3 text-xs text-amber-950 space-y-1">
        <p className="font-semibold">
          Unresolved P3.4.1 Business Policies Remain Unconfigured (Fail-Closed)
        </p>
        <p>
          Expiry tracking scope, expired-stock exceptions, near-expiry warning thresholds, batch
          splitting/merging, batch-level opening stock rules, and quarantine release authorization
          have no invented defaults. Supply explicit policy parameters when running read-only FEFO
          previews or expiry evaluations.
        </p>
      </div>

      {/* Product lookup bar */}
      <section
        aria-label="Product batch lookup"
        className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
      >
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-900">
            Batch Balances, Traceability &amp; Reconciliation Lookup
          </h2>
          <p className="text-xs text-slate-600">
            Reads authoritative batch records and derived batch projections directly from{' '}
            <span className="font-mono" dir="ltr">
              /api/inventory/batches
            </span>{' '}
            and{' '}
            <span className="font-mono" dir="ltr">
              /api/inventory/products/:productId/batch-balances
            </span>
            . Exact BigInt strings (<span className="font-mono">QUANTITY_SCALE = 1000</span>) are
            never coerced to floats or calculated in the browser.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadOverview(productIdInput, true);
          }}
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
        >
          <div className="md:col-span-8 space-y-1">
            <label htmlFor="inv-batch-product-id" className="block text-xs font-medium text-slate-700">
              Product ID
            </label>
            <input
              id="inv-batch-product-id"
              type="text"
              dir="ltr"
              value={productIdInput}
              onChange={(e) => {
                setProductIdInput(e.target.value);
                if (lookupValidationError) setLookupValidationError(null);
              }}
              placeholder="e.g. prod-001"
              className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>

          <div className="md:col-span-4 flex items-center gap-2">
            <button
              type="submit"
              disabled={loadingOverview}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{loadingOverview ? 'Loading…' : 'Inspect Batches'}</span>
            </button>
            <button
              type="button"
              disabled={loadingOverview || activeProductId.length === 0}
              onClick={() => {
                onRefreshRequested();
                void loadOverview(activeProductId, true);
              }}
              aria-label="Refresh batch balances"
              className="inline-flex items-center justify-center p-2 text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingOverview ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </form>

        {lookupValidationError && <InventoryInlineError message={lookupValidationError} />}
        {overviewError && <InventoryInlineError message={overviewError.message} code={overviewError.code} />}
      </section>

      {/* Batch Balances Table */}
      {overview && (
        <section
          aria-label="Batch-level balances"
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Batches · <span className="font-mono" dir="ltr">{overview.productId}</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Registered batches: {overview.batches.length} · Projected batch balances:{' '}
                {overview.batchBalanceTotal}
              </p>
            </div>

            <button
              type="button"
              disabled={loadingAggRecon}
              onClick={() => void loadAggregateReconciliation(overview.productId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
            >
              <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {loadingAggRecon ? 'Reconciling…' : 'Aggregate Reconciliation'}
              </span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                  <th className="py-2 px-3 whitespace-nowrap">Batch Number / ID</th>
                  <th className="py-2 px-3 whitespace-nowrap">Lifecycle</th>
                  <th className="py-2 px-3 whitespace-nowrap">Expiry Date</th>
                  <th className="py-2 px-3 text-right whitespace-nowrap">Available</th>
                  <th className="py-2 px-3 text-right whitespace-nowrap">Unavailable</th>
                  <th className="py-2 px-3 text-right whitespace-nowrap">On-Hand</th>
                  <th className="py-2 px-3 text-right whitespace-nowrap">Seq</th>
                  <th className="py-2 px-3 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-slate-800">
                {overview.batches.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 px-3 text-center text-slate-500">
                      No batch records registered for this product in the authorized tenant scope.
                    </td>
                  </tr>
                ) : (
                  overview.batches.map((batch) => {
                    const bal = overview.balancesByBatchId[batch.identity.id];
                    const isSelected = selectedBatchId === batch.identity.id;
                    return (
                      <tr
                        key={batch.identity.id}
                        className={isSelected ? 'bg-slate-100/80' : 'hover:bg-slate-50/70'}
                      >
                        <td className="py-2.5 px-3 font-mono whitespace-nowrap" dir="ltr">
                          <div className="font-medium text-slate-900">
                            {batch.identity.batchNumber}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {batch.identity.id} · Unit: {batch.identity.baseUnitId}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-medium text-slate-900">
                            {formatBatchLifecycleStatusLabel(batch.lifecycle.status)}
                          </div>
                          {batch.lifecycle.statusReason && (
                            <div className="text-[11px] text-slate-500 max-w-44 truncate">
                              {batch.lifecycle.statusReason}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono whitespace-nowrap" dir="ltr">
                          {batch.identity.expiryDate ? (
                            <span>{batch.identity.expiryDate}</span>
                          ) : (
                            <span className="font-sans text-amber-800 font-medium">
                              Missing expiry
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                          {bal ? (
                            <>
                              <div className="text-emerald-800 font-medium">
                                {formatScaledInventoryQuantity(bal.availableQty)}
                              </div>
                              <div className="text-[11px] text-slate-500">{bal.availableQty}</div>
                            </>
                          ) : (
                            <span className="font-sans text-slate-500">No projection</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                          {bal ? (
                            <>
                              <div className="text-amber-800 font-medium">
                                {formatScaledInventoryQuantity(bal.unavailableQty)}
                              </div>
                              <div className="text-[11px] text-slate-500">{bal.unavailableQty}</div>
                            </>
                          ) : (
                            <span className="font-sans text-slate-500">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                          {bal ? (
                            <>
                              <div className="text-slate-900 font-medium">
                                {formatScaledInventoryQuantity(bal.onHandQty)}
                              </div>
                              <div className="text-[11px] text-slate-500">{bal.onHandQty}</div>
                            </>
                          ) : (
                            <span className="font-sans text-slate-500">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                          {bal ? (bal.lastProcessedSequence ?? '—') : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void loadBatchDetail(batch.identity.id, overview.productId)}
                            className="text-xs font-medium text-slate-900 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 rounded"
                          >
                            Trace &amp; Reconcile
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-500">
            Batches showing <span className="font-medium">No projection</span> have no derived
            balance record yet — distinct from an actual <span className="font-mono">0.000</span>{' '}
            balance established by posted movements.
          </p>
        </section>
      )}

      {/* Aggregate Product Batch Reconciliation */}
      {(loadingAggRecon || aggReconError || aggRecon) && (
        <section
          aria-label="Aggregate product batch reconciliation"
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              {aggRecon?.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
              )}
              <h3 className="text-sm font-semibold text-slate-900">
                Aggregate Batch-to-Product Reconciliation (Read-Only)
              </h3>
            </div>
            {aggRecon && (
              <span className="text-xs font-mono text-slate-500" dir="ltr">
                {aggRecon.ok ? 'STATUS: OK' : `DISCREPANCIES: ${aggRecon.discrepancies.length}`} ·
                Batches: {aggRecon.batchCount} · Unbatched Movements: {aggRecon.unbatchedMovementCount} ·{' '}
                Checked: {aggRecon.checkedAt}
              </span>
            )}
          </div>

          {loadingAggRecon && <p className="text-xs text-slate-500">Running read-only reconciliation…</p>}
          {aggReconError && (
            <InventoryInlineError message={aggReconError.message} code={aggReconError.code} />
          )}

          {aggRecon && (
            <div className="space-y-4">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                      <th className="py-2 px-3">Bucket</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Sum of Batches</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Product Ledger</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Product Projection</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 font-mono tabular-nums text-slate-800" dir="ltr">
                    <tr>
                      <td className="py-2 px-3 font-sans text-slate-700">Available</td>
                      <td className="py-2 px-3 text-right">
                        {formatQtyPair(aggRecon.batchSumAvailableQty)} ({aggRecon.batchSumAvailableQty})
                      </td>
                      <td className="py-2 px-3 text-right">
                        {formatQtyPair(aggRecon.ledgerProductAvailableQty)} ({aggRecon.ledgerProductAvailableQty})
                      </td>
                      <td className="py-2 px-3 text-right">
                        {aggRecon.productProjectionAvailableQty !== null
                          ? `${formatQtyPair(aggRecon.productProjectionAvailableQty)} (${aggRecon.productProjectionAvailableQty})`
                          : 'Missing projection'}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-sans text-slate-700">Unavailable</td>
                      <td className="py-2 px-3 text-right">
                        {formatQtyPair(aggRecon.batchSumUnavailableQty)} ({aggRecon.batchSumUnavailableQty})
                      </td>
                      <td className="py-2 px-3 text-right">
                        {formatQtyPair(aggRecon.ledgerProductUnavailableQty)} ({aggRecon.ledgerProductUnavailableQty})
                      </td>
                      <td className="py-2 px-3 text-right">
                        {aggRecon.productProjectionUnavailableQty !== null
                          ? `${formatQtyPair(aggRecon.productProjectionUnavailableQty)} (${aggRecon.productProjectionUnavailableQty})`
                          : 'Missing projection'}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-sans text-slate-700">On-Hand</td>
                      <td className="py-2 px-3 text-right">
                        {formatQtyPair(aggRecon.batchSumOnHandQty)} ({aggRecon.batchSumOnHandQty})
                      </td>
                      <td className="py-2 px-3 text-right">
                        {formatQtyPair(aggRecon.ledgerProductOnHandQty)} ({aggRecon.ledgerProductOnHandQty})
                      </td>
                      <td className="py-2 px-3 text-right">
                        {aggRecon.productProjectionOnHandQty !== null
                          ? `${formatQtyPair(aggRecon.productProjectionOnHandQty)} (${aggRecon.productProjectionOnHandQty})`
                          : 'Missing projection'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {aggRecon.discrepancies.length > 0 && (
                <div className="overflow-x-auto border border-red-200 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-red-200 bg-red-50/70 text-red-900 font-medium">
                        <th className="py-2 px-3 whitespace-nowrap">Code</th>
                        <th className="py-2 px-3 whitespace-nowrap">Batch</th>
                        <th className="py-2 px-3">Message</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Expected</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Actual</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Diff (BigInt)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-red-200 text-red-950">
                      {aggRecon.discrepancies.map((d, idx) => (
                        <tr key={`${d.code}-${d.batchId ?? 'agg'}-${idx}`}>
                          <td className="py-2 px-3 font-mono whitespace-nowrap" dir="ltr">
                            {formatBatchReconciliationCodeLabel(d.code)}
                          </td>
                          <td className="py-2 px-3 font-mono whitespace-nowrap" dir="ltr">
                            {d.batchId ?? '—'}
                          </td>
                          <td className="py-2 px-3">{d.message}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                            {d.expected ?? '—'}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                            {d.actual ?? '—'}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                            {d.difference ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <p className="text-[11px] text-slate-500">
                Read-only verification only. Projection repair/rebuild endpoints are intentionally
                not exposed via HTTP API or UI.
              </p>
            </div>
          )}
        </section>
      )}

      {/* Single-Batch Detail: Traceability Movements & Reconciliation */}
      {(loadingDetail || detailError || batchDetail) && (
        <section
          aria-label="Selected batch traceability and reconciliation"
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Batch Traceability &amp; Reconciliation
              {batchDetail ? (
                <span className="font-mono font-normal text-slate-600" dir="ltr">
                  {' '}
                  · {batchDetail.batch.identity.batchNumber} ({batchDetail.batch.identity.id})
                </span>
              ) : null}
            </h3>
            <button
              type="button"
              onClick={() => {
                setSelectedBatchId(null);
                setBatchDetail(null);
                setSingleEval(null);
              }}
              className="text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Clear
            </button>
          </div>

          {loadingDetail && <p className="text-xs text-slate-500">Loading batch traceability…</p>}
          {detailError && <InventoryInlineError message={detailError.message} code={detailError.code} />}

          {batchDetail && (
            <div className="space-y-5">
              {/* Identity metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="border border-slate-200 rounded-md p-3 space-y-0.5">
                  <p className="text-slate-500">Manufacturing / Expiry</p>
                  <p className="font-mono text-slate-900" dir="ltr">
                    {batchDetail.batch.identity.manufacturingDate ?? '—'} /{' '}
                    {batchDetail.batch.identity.expiryDate ?? 'Missing'}
                  </p>
                </div>
                <div className="border border-slate-200 rounded-md p-3 space-y-0.5">
                  <p className="text-slate-500">Lifecycle Status</p>
                  <p className="font-medium text-slate-900">
                    {formatBatchLifecycleStatusLabel(batchDetail.batch.lifecycle.status)} · v
                    {batchDetail.batch.lifecycle.version}
                  </p>
                </div>
                <div className="border border-slate-200 rounded-md p-3 space-y-0.5">
                  <p className="text-slate-500">Supplier Lot Ref</p>
                  <p className="font-mono text-slate-900" dir="ltr">
                    {batchDetail.batch.identity.supplierBatchRef ?? '—'}
                  </p>
                </div>
                <div className="border border-slate-200 rounded-md p-3 space-y-0.5">
                  <p className="text-slate-500">Projection Record</p>
                  <p className="font-mono text-slate-900" dir="ltr">
                    {batchDetail.balanceMissing || !batchDetail.balance
                      ? 'Missing (HTTP 404)'
                      : `v${batchDetail.balance.version} · Seq ${batchDetail.balance.lastProcessedSequence ?? '—'}`}
                  </p>
                </div>
              </div>

              {/* Batch Movement History */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h4 className="text-xs font-semibold text-slate-900">
                    Batch Movement Legs ({batchDetail.movements.total})
                  </h4>
                  <span className="text-[11px] text-slate-500">
                    Contract note: GET /batches/:batchId/movements returns BatchLinkedMovementRef
                    legs without sequence or postedAt fields.
                  </span>
                </div>
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                        <th className="py-2 px-3 whitespace-nowrap">Transaction ID</th>
                        <th className="py-2 px-3 whitespace-nowrap">Movement ID</th>
                        <th className="py-2 px-3 whitespace-nowrap">Dir</th>
                        <th className="py-2 px-3 whitespace-nowrap">Bucket</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Quantity</th>
                        <th className="py-2 px-3 whitespace-nowrap">Reversal Link</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 font-mono tabular-nums text-slate-800" dir="ltr">
                      {batchDetail.movements.items.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-4 px-3 text-center font-sans text-slate-500">
                            No committed batch movement legs found for this batch.
                          </td>
                        </tr>
                      ) : (
                        batchDetail.movements.items.map((leg) => (
                          <tr key={`${leg.movementId}-${leg.batchId}`}>
                            <td className="py-2 px-3 whitespace-nowrap">{leg.transactionId}</td>
                            <td className="py-2 px-3 whitespace-nowrap">{leg.movementId}</td>
                            <td className="py-2 px-3 font-semibold whitespace-nowrap">
                              {formatDirectionLabel(leg.direction)}
                            </td>
                            <td className="py-2 px-3 font-sans whitespace-nowrap">
                              {formatBucketLabel(leg.bucket)}
                            </td>
                            <td className="py-2 px-3 text-right whitespace-nowrap">
                              {formatScaledInventoryQuantity(leg.quantity)}{' '}
                              <span className="text-[11px] text-slate-500">({leg.quantity})</span>
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap text-[11px] text-slate-600">
                              {leg.reversesMovementId
                                ? `Reverses ${leg.reversesMovementId} / ${leg.reversesBatchId ?? '—'}`
                                : '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Single-batch Reconciliation */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-slate-900">
                    Single-Batch Reconciliation (Read-Only)
                  </h4>
                  <span className="text-[11px] font-mono text-slate-500" dir="ltr">
                    {batchDetail.reconciliation.ok
                      ? 'STATUS: OK'
                      : `DISCREPANCIES: ${batchDetail.reconciliation.discrepancies.length}`}
                    {' · '}
                    Checked: {batchDetail.reconciliation.checkedAt}
                  </span>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                        <th className="py-2 px-3">Metric</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Authoritative Ledger</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Batch Projection</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 font-mono tabular-nums text-slate-800" dir="ltr">
                      <tr>
                        <td className="py-2 px-3 font-sans text-slate-700">Leg / Movement Count</td>
                        <td className="py-2 px-3 text-right">{batchDetail.reconciliation.ledgerLegCount}</td>
                        <td className="py-2 px-3 text-right">
                          {batchDetail.reconciliation.projectionMovementCount ?? '—'}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-sans text-slate-700">Max / Checkpoint Seq</td>
                        <td className="py-2 px-3 text-right">
                          {batchDetail.reconciliation.ledgerMaxSequence ?? '—'}
                        </td>
                        <td className="py-2 px-3 text-right">
                          {batchDetail.reconciliation.projectionLastSequence ?? '—'}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-sans text-slate-700">Available Qty</td>
                        <td className="py-2 px-3 text-right">
                          {formatQtyPair(batchDetail.reconciliation.ledgerAvailableQty)} (
                          {batchDetail.reconciliation.ledgerAvailableQty})
                        </td>
                        <td className="py-2 px-3 text-right">
                          {batchDetail.reconciliation.projectionAvailableQty !== null
                            ? `${formatQtyPair(batchDetail.reconciliation.projectionAvailableQty)} (${batchDetail.reconciliation.projectionAvailableQty})`
                            : '—'}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-sans text-slate-700">Unavailable Qty</td>
                        <td className="py-2 px-3 text-right">
                          {formatQtyPair(batchDetail.reconciliation.ledgerUnavailableQty)} (
                          {batchDetail.reconciliation.ledgerUnavailableQty})
                        </td>
                        <td className="py-2 px-3 text-right">
                          {batchDetail.reconciliation.projectionUnavailableQty !== null
                            ? `${formatQtyPair(batchDetail.reconciliation.projectionUnavailableQty)} (${batchDetail.reconciliation.projectionUnavailableQty})`
                            : '—'}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-sans text-slate-700">On-Hand Qty</td>
                        <td className="py-2 px-3 text-right">
                          {formatQtyPair(batchDetail.reconciliation.ledgerOnHandQty)} (
                          {batchDetail.reconciliation.ledgerOnHandQty})
                        </td>
                        <td className="py-2 px-3 text-right">
                          {batchDetail.reconciliation.projectionOnHandQty !== null
                            ? `${formatQtyPair(batchDetail.reconciliation.projectionOnHandQty)} (${batchDetail.reconciliation.projectionOnHandQty})`
                            : '—'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {batchDetail.reconciliation.discrepancies.length > 0 && (
                  <div className="overflow-x-auto border border-red-200 rounded-md">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-red-200 bg-red-50/70 text-red-900 font-medium">
                          <th className="py-2 px-3 whitespace-nowrap">Code</th>
                          <th className="py-2 px-3">Message</th>
                          <th className="py-2 px-3 text-right whitespace-nowrap">Expected</th>
                          <th className="py-2 px-3 text-right whitespace-nowrap">Actual</th>
                          <th className="py-2 px-3 text-right whitespace-nowrap">Diff (BigInt)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-red-200 text-red-950">
                        {batchDetail.reconciliation.discrepancies.map((d, idx) => (
                          <tr key={`${d.code}-${idx}`}>
                            <td className="py-2 px-3 font-mono whitespace-nowrap" dir="ltr">
                              {d.code}
                            </td>
                            <td className="py-2 px-3">{d.message}</td>
                            <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                              {d.expected ?? '—'}
                            </td>
                            <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                              {d.actual ?? '—'}
                            </td>
                            <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                              {d.difference ?? '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Explicit Business Date / Timezone Inputs (Shared by FEFO & Expiry) */}
      <section
        aria-label="Explicit business date and timezone"
        className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
      >
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-900">
            Explicit Business Date / Timezone (Required for FEFO &amp; Expiry)
          </h2>
          <p className="text-xs text-slate-600">
            Server rejects implicit UTC/local clock fallbacks. Provide either a strict date-only{' '}
            <span className="font-mono" dir="ltr">YYYY-MM-DD</span> or an explicit ISO-8601 instant
            paired with an IANA timezone.
          </p>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Business date input mode">
          <button
            type="button"
            aria-pressed={timeMode === 'date'}
            onClick={() => setTimeMode('date')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 ${
              timeMode === 'date'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            Date-Only (YYYY-MM-DD)
          </button>
          <button
            type="button"
            aria-pressed={timeMode === 'instant_tz'}
            onClick={() => setTimeMode('instant_tz')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 ${
              timeMode === 'instant_tz'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            Instant + IANA Timezone
          </button>
        </div>

        {timeMode === 'date' ? (
          <div className="max-w-xs space-y-1">
            <label htmlFor="inv-batch-business-date" className="block text-xs font-medium text-slate-700">
              Business Date (YYYY-MM-DD)
            </label>
            <input
              id="inv-batch-business-date"
              type="text"
              dir="ltr"
              value={businessDateInput}
              onChange={(e) => setBusinessDateInput(e.target.value)}
              placeholder="e.g. 2026-12-20"
              className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-w-2xl">
            <div className="space-y-1">
              <label htmlFor="inv-batch-instant-iso" className="block text-xs font-medium text-slate-700">
                ISO-8601 Instant
              </label>
              <input
                id="inv-batch-instant-iso"
                type="text"
                dir="ltr"
                value={instantIsoInput}
                onChange={(e) => setInstantIsoInput(e.target.value)}
                placeholder="e.g. 2026-12-20T09:00:00Z"
                className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="inv-batch-timezone" className="block text-xs font-medium text-slate-700">
                IANA Timezone
              </label>
              <input
                id="inv-batch-timezone"
                type="text"
                dir="ltr"
                value={timezoneInput}
                onChange={(e) => setTimezoneInput(e.target.value)}
                placeholder="e.g. Asia/Karachi"
                className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>
          </div>
        )}
      </section>

      {/* FEFO Allocation Preview (Read-Only Planning) */}
      <section
        aria-label="FEFO allocation preview"
        className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
      >
        <div className="space-y-1 border-b border-slate-200 pb-3">
          <h2 className="text-sm font-semibold text-slate-900">
            FEFO Allocation Preview (Read-Only Planning)
          </h2>
          <p className="text-xs text-slate-600">
            Planning preview only — generated by{' '}
            <span className="font-mono" dir="ltr">
              POST /api/inventory/fefo/plan
            </span>{' '}
            with server-derived <span className="font-mono">verifiedReceiptSequence</span>{' '}
            tie-breaking. Does <strong>not</strong> reserve stock, mutate the ledger, or authorize
            partial/expired issue execution.
          </p>
        </div>

        <form onSubmit={(e) => void handleFefoSubmit(e)} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3 space-y-1">
            <label htmlFor="inv-fefo-qty" className="block text-xs font-medium text-slate-700">
              Requested Qty (max 3 dp)
            </label>
            <input
              id="inv-fefo-qty"
              type="text"
              inputMode="decimal"
              dir="ltr"
              value={fefoQtyInput}
              onChange={(e) => setFefoQtyInput(e.target.value)}
              placeholder="e.g. 25.500"
              className="w-full px-3 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label htmlFor="inv-fefo-unit" className="block text-xs font-medium text-slate-700">
              Base Unit ID (optional)
            </label>
            <input
              id="inv-fefo-unit"
              type="text"
              dir="ltr"
              value={fefoBaseUnitInput}
              onChange={(e) => setFefoBaseUnitInput(e.target.value)}
              placeholder="e.g. unit-ea"
              className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label htmlFor="inv-fefo-boundary" className="block text-xs font-medium text-slate-700">
              Expiry Boundary Policy
            </label>
            <select
              id="inv-fefo-boundary"
              value={fefoBoundary}
              onChange={(e) => setFefoBoundary(e.target.value as '' | ExpiryBoundaryPolicy)}
              className="w-full px-3 py-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            >
              <option value="">Select boundary…</option>
              <option value={ExpiryBoundaryPolicy.OnOrAfter}>on_or_after (expired on date)</option>
              <option value={ExpiryBoundaryPolicy.After}>after (valid through date)</option>
            </select>
          </div>

          <div className="md:col-span-2 space-y-1">
            <label htmlFor="inv-fefo-tracking" className="block text-xs font-medium text-slate-700">
              Expiry Tracking Required
            </label>
            <select
              id="inv-fefo-tracking"
              value={fefoExpiryRequired}
              onChange={(e) => setFefoExpiryRequired(e.target.value as '' | 'true' | 'false')}
              className="w-full px-3 py-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            >
              <option value="">Select policy…</option>
              <option value="true">Yes (exclude missing expiry)</option>
              <option value="false">No (allow missing expiry)</option>
            </select>
          </div>

          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={fefoLoading || activeProductId.length === 0}
              className="w-full px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
            >
              {fefoLoading ? 'Generating Plan…' : 'Preview FEFO Plan'}
            </button>
          </div>
        </form>

        {fefoValidationError && <InventoryInlineError message={fefoValidationError} />}
        {fefoError && <InventoryInlineError message={fefoError.message} code={fefoError.code} />}

        {fefoPlan && (
          <div className="space-y-4 pt-2">
            {!fefoPlan.projectionCompleteness.isComplete && (
              <div
                role="alert"
                className="flex items-start gap-2.5 border border-red-300 bg-red-50 rounded-md px-4 py-3 text-xs text-red-950"
              >
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Incomplete Batch Projection Data ({fefoPlan.projectionCompleteness.status})
                  </p>
                  <p>
                    {fefoPlan.projectionCompleteness.missingProjectionCount} ledger-committed
                    batch(es) are missing balance projections and were NOT evaluated in this plan.
                    Do not treat this FEFO preview as complete; run batch reconciliation first.
                  </p>
                  {fefoPlan.projectionCompleteness.unprojectedCommittedBatches.length > 0 && (
                    <p className="font-mono text-[11px]" dir="ltr">
                      Unprojected:{' '}
                      {fefoPlan.projectionCompleteness.unprojectedCommittedBatches
                        .map(
                          (b) =>
                            `${b.batchNumber} (${b.batchId}, legs: ${b.committedLegCount}, seq: ${b.latestCommittedSequence ?? '—'})`,
                        )
                        .join('; ')}
                    </p>
                  )}
                  {fefoPlan.projectionCompleteness.orphanedLedgerBatchIds.length > 0 && (
                    <p className="font-mono text-[11px]" dir="ltr">
                      Orphaned ledger batch IDs:{' '}
                      {fefoPlan.projectionCompleteness.orphanedLedgerBatchIds.join(', ')}
                    </p>
                  )}
                </div>
              </div>
            )}

            <div
              role="status"
              aria-live="polite"
              className={`border rounded-md px-4 py-3 text-xs space-y-1 ${
                fefoPlan.hasShortfall || !fefoPlan.projectionCompleteness.isComplete
                  ? 'border-amber-300 bg-amber-50 text-amber-950'
                  : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
              }`}
            >
              <p className="font-semibold">
                Plan Status: {fefoPlan.status}
                {!fefoPlan.projectionCompleteness.isComplete
                  ? ` (${fefoPlan.projectionCompleteness.status})`
                  : ''}{' '}
                · Business Date:{' '}
                <span className="font-mono" dir="ltr">{fefoPlan.businessDate}</span> · Planning
                Preview Only (partialIssueAuthorized:{' '}
                <span className="font-mono">{String(fefoPlan.partialIssueAuthorized)}</span>)
              </p>
              <p className="font-mono" dir="ltr">
                Requested: {formatQtyPair(fefoPlan.requestedQty)} ({fefoPlan.requestedQty}) ·
                Planned Allocated: {formatQtyPair(fefoPlan.totalAllocatedQty)} (
                {fefoPlan.totalAllocatedQty}) · Unallocated Shortfall:{' '}
                {formatQtyPair(fefoPlan.remainingUnallocatedQty)} ({fefoPlan.remainingUnallocatedQty})
                {fefoPlan.isPartialPlan ? ' · PARTIAL PLAN (not authorized for execution)' : ''}
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-900">
                Server-Ranked Planned Allocations ({fefoPlan.allocations.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                      <th className="py-2 px-3 whitespace-nowrap">Rank</th>
                      <th className="py-2 px-3 whitespace-nowrap">Batch Number / ID</th>
                      <th className="py-2 px-3 whitespace-nowrap">Expiry Date</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Verified Receipt Seq</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Avail Before</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Planned Alloc</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Avail After (Est.)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 font-mono tabular-nums text-slate-800" dir="ltr">
                    {fefoPlan.allocations.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-4 px-3 text-center font-sans text-slate-500">
                          No eligible batches could be allocated for this preview.
                        </td>
                      </tr>
                    ) : (
                      fefoPlan.allocations.map((line) => (
                        <tr key={line.batchId}>
                          <td className="py-2 px-3 whitespace-nowrap">#{line.rank}</td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            <span className="font-medium text-slate-900">{line.batchNumber}</span>{' '}
                            <span className="text-slate-500">({line.batchId})</span>
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {line.expiryDate ?? 'Missing expiry'}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {line.verifiedReceiptSequence}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {formatScaledInventoryQuantity(line.availableBeforeQty)} ({line.availableBeforeQty})
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-slate-900 whitespace-nowrap">
                            {formatScaledInventoryQuantity(line.allocatedQty)} ({line.allocatedQty})
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {formatScaledInventoryQuantity(line.availableAfterPlannedQty)} ({line.availableAfterPlannedQty})
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {fefoPlan.excludedBatches.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  Excluded Batches ({fefoPlan.excludedBatches.length})
                </h3>
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                        <th className="py-2 px-3 whitespace-nowrap">Batch Number / ID</th>
                        <th className="py-2 px-3 whitespace-nowrap">Lifecycle</th>
                        <th className="py-2 px-3 whitespace-nowrap">Expiry Date</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Avail / Unavail</th>
                        <th className="py-2 px-3">Exclusion Reasons</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-slate-800">
                      {fefoPlan.excludedBatches.map((ex) => (
                        <tr key={ex.batchId}>
                          <td className="py-2 px-3 font-mono whitespace-nowrap" dir="ltr">
                            {ex.batchNumber} ({ex.batchId})
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {formatBatchLifecycleStatusLabel(ex.lifecycleStatus)}
                          </td>
                          <td className="py-2 px-3 font-mono whitespace-nowrap" dir="ltr">
                            {ex.expiryDate ?? 'Missing expiry'}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap" dir="ltr">
                            {formatScaledInventoryQuantity(ex.availableQty)} /{' '}
                            {formatScaledInventoryQuantity(ex.unavailableQty)}
                          </td>
                          <td className="py-2 px-3">
                            {ex.reasons.map(formatBatchExclusionReasonLabel).join(' · ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Expiry Lifecycle & Intelligence */}
      <section
        aria-label="Expiry lifecycle and intelligence"
        className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
      >
        <div className="space-y-1 border-b border-slate-200 pb-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Expiry Lifecycle &amp; Intelligence (Read-Only)
          </h2>
          <p className="text-xs text-slate-600">
            Separates factual expiry state from optional business risk classification via{' '}
            <span className="font-mono" dir="ltr">
              POST /api/inventory/expiry/intelligence
            </span>
            . Leave Near-Expiry Threshold blank to keep it unconfigured (<span className="font-mono">null</span>).
          </p>
        </div>

        <form
          onSubmit={(e) => void handleExpiryIntelligenceSubmit(e)}
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
        >
          <div className="md:col-span-2 space-y-1">
            <label htmlFor="inv-exp-policy-version" className="block text-xs font-medium text-slate-700">
              Policy Version
            </label>
            <input
              id="inv-exp-policy-version"
              type="text"
              dir="ltr"
              value={expiryPolicyVersion}
              onChange={(e) => setExpiryPolicyVersion(e.target.value)}
              placeholder="e.g. eval-v1"
              className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>

          <div className="md:col-span-3 space-y-1">
            <label htmlFor="inv-exp-boundary" className="block text-xs font-medium text-slate-700">
              Expiry Boundary Policy
            </label>
            <select
              id="inv-exp-boundary"
              value={expiryBoundary}
              onChange={(e) => setExpiryBoundary(e.target.value as '' | ExpiryBoundaryPolicy)}
              className="w-full px-3 py-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            >
              <option value="">Select boundary…</option>
              <option value={ExpiryBoundaryPolicy.OnOrAfter}>on_or_after (expired on date)</option>
              <option value={ExpiryBoundaryPolicy.After}>after (valid through date)</option>
            </select>
          </div>

          <div className="md:col-span-2 space-y-1">
            <label htmlFor="inv-exp-tracking" className="block text-xs font-medium text-slate-700">
              Expiry Tracking
            </label>
            <select
              id="inv-exp-tracking"
              value={expiryTrackingRequired}
              onChange={(e) => setExpiryTrackingRequired(e.target.value as '' | 'true' | 'false')}
              className="w-full px-3 py-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            >
              <option value="">Select policy…</option>
              <option value="true">Required</option>
              <option value="false">Optional</option>
            </select>
          </div>

          <div className="md:col-span-2 space-y-1">
            <label htmlFor="inv-exp-threshold" className="block text-xs font-medium text-slate-700">
              Near-Expiry Days (optional)
            </label>
            <input
              id="inv-exp-threshold"
              type="text"
              inputMode="numeric"
              dir="ltr"
              value={nearExpiryDaysInput}
              onChange={(e) => setNearExpiryDaysInput(e.target.value)}
              placeholder="Unconfigured (null)"
              className="w-full px-3 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>

          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={expiryLoading || activeProductId.length === 0}
              className="w-full px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
            >
              {expiryLoading ? 'Evaluating…' : 'Run Expiry Intelligence'}
            </button>
          </div>
        </form>

        {expiryValidationError && <InventoryInlineError message={expiryValidationError} />}
        {expiryError && <InventoryInlineError message={expiryError.message} code={expiryError.code} />}

        {expiryReport && (
          <div className="space-y-5 pt-2">
            {!expiryReport.projectionCompleteness.isComplete && (
              <div
                role="alert"
                className="flex items-start gap-2.5 border border-red-300 bg-red-50 rounded-md px-4 py-3 text-xs text-red-950"
              >
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Incomplete Batch Projection Data ({expiryReport.projectionCompleteness.status})
                  </p>
                  <p>
                    {expiryReport.projectionCompleteness.missingProjectionCount} ledger-committed
                    batch(es) are missing balance projections and are excluded from the totals
                    below. Run batch reconciliation before trusting expiry totals.
                  </p>
                  {expiryReport.projectionCompleteness.unprojectedCommittedBatches.length > 0 && (
                    <p className="font-mono text-[11px]" dir="ltr">
                      Unprojected:{' '}
                      {expiryReport.projectionCompleteness.unprojectedCommittedBatches
                        .map(
                          (b) =>
                            `${b.batchNumber} (${b.batchId}, legs: ${b.committedLegCount}, seq: ${b.latestCommittedSequence ?? '—'})`,
                        )
                        .join('; ')}
                    </p>
                  )}
                  {expiryReport.projectionCompleteness.orphanedLedgerBatchIds.length > 0 && (
                    <p className="font-mono text-[11px]" dir="ltr">
                      Orphaned ledger batch IDs:{' '}
                      {expiryReport.projectionCompleteness.orphanedLedgerBatchIds.join(', ')}
                    </p>
                  )}
                </div>
              </div>
            )}

            {expiryReport.totals.staleProjectionCount > 0 && (
              <div
                role="alert"
                className="flex items-start gap-2.5 border border-amber-300 bg-amber-50 rounded-md px-4 py-3 text-xs text-amber-950"
              >
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  <strong className="font-semibold">
                    {expiryReport.totals.staleProjectionCount} batch projection(s) are stale
                  </strong>{' '}
                  compared against each batch&apos;s latest committed ledger movement. Evaluate
                  reconciliation before trusting availability totals.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="border border-slate-200 rounded-md p-3 space-y-0.5">
                <p className="text-slate-500">Evaluated Batches</p>
                <p className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {expiryReport.totals.evaluatedBatchCount}
                </p>
                <p className="text-[11px] font-mono text-slate-500" dir="ltr">
                  FEFO eligible: {expiryReport.totals.fefoEligibleBatchCount} (
                  {formatQtyPair(expiryReport.totals.fefoEligibleAvailableQty)})
                </p>
              </div>
              <div className="border border-slate-200 rounded-md p-3 space-y-0.5">
                <p className="text-slate-500">Expired Batches (Factual)</p>
                <p className="text-lg font-semibold font-mono tabular-nums text-red-700">
                  {expiryReport.expired.batchCount}
                </p>
                <p className="text-[11px] font-mono text-slate-500" dir="ltr">
                  On-hand: {formatQtyPair(expiryReport.expired.onHandQty)} (
                  {expiryReport.expired.onHandQty})
                </p>
              </div>
              <div className="border border-slate-200 rounded-md p-3 space-y-0.5">
                <p className="text-slate-500">Missing Expiry Date</p>
                <p className="text-lg font-semibold font-mono tabular-nums text-amber-700">
                  {expiryReport.missingExpiry.batchCount}
                </p>
                <p className="text-[11px] font-mono text-slate-500" dir="ltr">
                  On-hand: {formatQtyPair(expiryReport.missingExpiry.onHandQty)} (
                  {expiryReport.missingExpiry.onHandQty})
                </p>
              </div>
              <div className="border border-slate-200 rounded-md p-3 space-y-0.5">
                <p className="text-slate-500">Near-Expiry Summary</p>
                {expiryReport.nearExpirySummary ? (
                  <>
                    <p className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                      {expiryReport.nearExpirySummary.batchCount}
                    </p>
                    <p className="text-[11px] font-mono text-slate-500" dir="ltr">
                      Threshold: {expiryReport.policySnapshot.nearExpiryThresholdDays}d · On-hand:{' '}
                      {formatQtyPair(expiryReport.nearExpirySummary.onHandQty)}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-medium text-slate-700">Not configured</p>
                    <p className="text-[11px] text-slate-500">
                      No warning threshold was invented.
                    </p>
                  </>
                )}
              </div>
            </div>

            {expiryReport.upcomingByExpiryDate.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  Upcoming Unexpired Dates ({expiryReport.upcomingByExpiryDate.length})
                </h3>
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                        <th className="py-2 px-3 whitespace-nowrap">Expiry Date</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Days Until</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Batches</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Available</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Unavailable</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">On-Hand</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 font-mono tabular-nums text-slate-800" dir="ltr">
                      {expiryReport.upcomingByExpiryDate.map((bucket) => (
                        <tr key={bucket.expiryDate}>
                          <td className="py-2 px-3 whitespace-nowrap">{bucket.expiryDate}</td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {bucket.daysUntilExpiry}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {bucket.batchCount}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {formatQtyPair(bucket.availableQty)}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {formatQtyPair(bucket.unavailableQty)}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {formatQtyPair(bucket.onHandQty)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-900">
                Per-Batch Evaluations ({expiryReport.evaluations.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                      <th className="py-2 px-3 whitespace-nowrap">Batch</th>
                      <th className="py-2 px-3 whitespace-nowrap">Factual Expiry</th>
                      <th className="py-2 px-3 whitespace-nowrap">Risk Classification</th>
                      <th className="py-2 px-3 whitespace-nowrap">Projection Sync</th>
                      <th className="py-2 px-3">Reasons / Data Quality</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-slate-800">
                    {expiryReport.evaluations.map((ev) => (
                      <tr key={ev.batchId}>
                        <td className="py-2 px-3 font-mono whitespace-nowrap" dir="ltr">
                          <div className="font-medium text-slate-900">{ev.batchNumber}</div>
                          <div className="text-[11px] text-slate-500">
                            {ev.batchId} · {formatBatchLifecycleStatusLabel(ev.factual.lifecycleStatus)}
                          </div>
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {ev.factual.missingExpiry ? (
                            <span className="font-medium text-amber-800">Missing expiry</span>
                          ) : ev.factual.isExpired ? (
                            <span className="font-medium text-red-700" dir="ltr">
                              Expired ({ev.factual.expiryDate}, {ev.factual.daysUntilExpiry}d)
                            </span>
                          ) : (
                            <span className="font-mono" dir="ltr">
                              {ev.factual.expiryDate} ({ev.factual.daysUntilExpiry}d)
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          <div>{formatExpiryClassificationLabel(ev.riskClassification.classification)}</div>
                          <div className="text-[11px] text-slate-500">
                            {ev.riskClassification.status}
                          </div>
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {ev.projectionReference.isStaleProjection === true ? (
                            <span className="font-medium text-amber-800" dir="ltr">
                              Stale (seq {ev.projectionReference.lastProcessedSequence ?? 'none'} /{' '}
                              {ev.projectionReference.latestAuthoritativeBatchSequence ?? '—'})
                            </span>
                          ) : ev.projectionReference.isStaleProjection === false ? (
                            <span className="text-emerald-800" dir="ltr">
                              Current (seq {ev.projectionReference.lastProcessedSequence ?? '—'})
                            </span>
                          ) : (
                            <span className="text-slate-500">Unknown</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-700">
                          {[
                            ...ev.factual.exclusionReasons.map(formatBatchExclusionReasonLabel),
                            ...ev.factual.dataQualityReasons.map(formatDataQualityReasonLabel),
                          ].join(' · ') || 'Eligible'}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={singleEvalLoading}
                            onClick={() => void handleSingleBatchEvaluate(ev.batchId)}
                            className="text-xs font-medium text-slate-900 hover:underline cursor-pointer disabled:opacity-50"
                          >
                            Evaluate
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {singleEvalError && (
              <InventoryInlineError message={singleEvalError.message} code={singleEvalError.code} />
            )}

            {singleEval && (
              <div className="border border-slate-200 bg-slate-50 rounded-md p-4 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-slate-900">
                    Single-Batch Evaluation ·{' '}
                    <span className="font-mono" dir="ltr">{singleEval.batchNumber}</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => setSingleEval(null)}
                    className="text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
                <p className="font-mono text-[11px] text-slate-700" dir="ltr">
                  Policy: {singleEval.policySnapshot.policyVersion} · Boundary:{' '}
                  {singleEval.policySnapshot.expiryBoundaryPolicy} · Near-Expiry Threshold:{' '}
                  {singleEval.policySnapshot.nearExpiryThresholdDays ?? 'null (unconfigured)'}
                </p>
                <p className="text-slate-700">{singleEval.riskClassification.note}</p>
                <p className="font-mono text-[11px] text-slate-500 break-all" dir="ltr">
                  Reproducibility SHA-256 Digest (not durable audit persistence):{' '}
                  {singleEval.evaluationDigest}
                </p>
              </div>
            )}
          </div>
        )}

        <BlockedBatchMutationsNotice safety={expiryReport?.quarantineReleaseSafety ?? null} />
      </section>
    </div>
  );
}
