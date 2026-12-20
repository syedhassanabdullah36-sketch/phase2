import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Plus, Search, X } from 'lucide-react';
import {
  ApiErrorCode,
  DEFAULT_MAX_HIERARCHY_DEPTH,
  normalizeTaxonomyCode,
  TaxonomyError,
  TaxonomyLifecycleStatus,
  type CategoryRecord,
  type TaxonomyHistoryEntry,
} from '../../shared/index.ts';
import {
  archiveCategory,
  createCategory,
  formatTaxonomyErrorMessage,
  generateIdempotencyKey,
  getCategory,
  getCategoryHistory,
  isAbortedError,
  listCategories,
  RequestGuard,
  TaxonomyApiError,
  updateCategory,
  type TaxonomyClientOptions,
} from '../../services/taxonomyClient.ts';
import {
  buildCategoryHierarchyRows,
  formatTaxonomyLifecycleLabel,
  getTaxonomyLifecycleClass,
  InlineConfirmPanel,
  TaxonomyAuthBlockedBanner,
  TaxonomyFeedbackBanner,
  TaxonomyHistorySection,
  UnsavedChangesBanner,
} from './taxonomyUiHelpers.tsx';

type CategoryMode = 'list' | 'create' | 'detail';
const PAGE_SIZE = 50;

export interface CategoriesPanelProps {
  readonly contextKey: string;
  readonly clientOptions?: TaxonomyClientOptions;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

export function CategoriesPanel({
  contextKey,
  clientOptions,
  onDirtyChange,
}: CategoriesPanelProps) {
  const guardRef = useRef(new RequestGuard());
  const historyGuardRef = useRef(new RequestGuard());

  const [mode, setMode] = useState<CategoryMode>('list');
  const [items, setItems] = useState<readonly CategoryRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);

  const [search, setSearch] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState<TaxonomyLifecycleStatus | ''>('');
  const [rootsOnly, setRootsOnly] = useState(false);

  const [loading, setLoading] = useState(true);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selected, setSelected] = useState<CategoryRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [versionConflict, setVersionConflict] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [pendingBackPrompt, setPendingBackPrompt] = useState(false);

  const [showHistory, setShowHistory] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<readonly TaxonomyHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Form fields
  const [code, setCode] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameUr, setNameUr] = useState('');
  const [description, setDescription] = useState('');
  const [parentId, setParentId] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);

  const isReadOnly =
    mode === 'detail' && selected?.lifecycleStatus === TaxonomyLifecycleStatus.Archived;

  const isDirty = useMemo(() => {
    if (mode === 'create') {
      return (
        code.length > 0 ||
        nameEn.length > 0 ||
        nameUr.length > 0 ||
        description.length > 0 ||
        parentId.length > 0
      );
    }
    if (mode === 'detail' && selected && !isReadOnly) {
      return (
        code !== selected.code ||
        nameEn !== selected.nameEn ||
        nameUr !== selected.nameUr ||
        description !== (selected.description ?? '') ||
        parentId !== (selected.parentId ?? '')
      );
    }
    return false;
  }, [mode, selected, isReadOnly, code, nameEn, nameUr, description, parentId]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // Reset all state on tenant/auth context switch.
  useEffect(() => {
    const guard = guardRef.current;
    const historyGuard = historyGuardRef.current;
    return () => {
      guard.reset();
      historyGuard.reset();
    };
  }, []);

  useEffect(() => {
    guardRef.current.reset();
    historyGuardRef.current.reset();
    setMode('list');
    setItems([]);
    setTotal(0);
    setOffset(0);
    setSelected(null);
    setAuthBlocked(false);
    setListError(null);
    setFormError(null);
    setSuccessMessage(null);
    setVersionConflict(false);
    setConfirmArchive(false);
    setShowHistory(false);
    setHistoryEntries([]);
    setPendingBackPrompt(false);
    onDirtyChange?.(false);
  }, [contextKey, onDirtyChange]);

  const hydrateForm = useCallback((record: CategoryRecord | null) => {
    setCode(record?.code ?? '');
    setNameEn(record?.nameEn ?? '');
    setNameUr(record?.nameUr ?? '');
    setDescription(record?.description ?? '');
    setParentId(record?.parentId ?? '');
    setFieldError(null);
  }, []);

  const loadCategories = useCallback(async () => {
    const token = guardRef.current.begin();
    setLoading(true);
    setListError(null);
    setAuthBlocked(false);
    try {
      const result = await listCategories(
        {
          search: search.trim() || undefined,
          lifecycleStatus: lifecycleFilter || undefined,
          parentId: rootsOnly ? null : undefined,
          limit: PAGE_SIZE,
          offset,
        },
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) {
        return;
      }
      setItems(result.data.items);
      setTotal(result.data.total);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) {
        return;
      }
      if (err instanceof TaxonomyApiError && err.apiCode === ApiErrorCode.Unauthorized) {
        setAuthBlocked(true);
      }
      setListError(formatTaxonomyErrorMessage(err));
      setItems([]);
      setTotal(0);
    } finally {
      if (token.isCurrent()) {
        setLoading(false);
      }
    }
  }, [search, lifecycleFilter, rootsOnly, offset, clientOptions, contextKey]);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  const hierarchyRows = useMemo(() => buildCategoryHierarchyRows(items), [items]);

  const selectableParents = useMemo(
    () =>
      items.filter(
        (cat) =>
          cat.lifecycleStatus === TaxonomyLifecycleStatus.Active &&
          cat.id !== selected?.id,
      ),
    [items, selected?.id],
  );

  function resetFeedback() {
    setFormError(null);
    setFieldError(null);
    setVersionConflict(false);
    setSuccessMessage(null);
    setConfirmArchive(false);
  }

  function handleOpenCreate() {
    resetFeedback();
    setSelected(null);
    hydrateForm(null);
    setShowHistory(false);
    setHistoryEntries([]);
    setPendingBackPrompt(false);
    setMode('create');
  }

  async function handleSelect(cat: CategoryRecord) {
    resetFeedback();
    setSelected(cat);
    hydrateForm(cat);
    setShowHistory(false);
    setHistoryEntries([]);
    setPendingBackPrompt(false);
    setMode('detail');

    const token = guardRef.current.begin();
    try {
      const latest = await getCategory(cat.id, { ...clientOptions, signal: token.signal });
      if (!token.isCurrent()) {
        return;
      }
      setSelected(latest.data);
      hydrateForm(latest.data);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) {
        return;
      }
      setFormError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleReloadLatest() {
    if (!selected) {
      return;
    }
    resetFeedback();
    try {
      const latest = await getCategory(selected.id, clientOptions);
      setSelected(latest.data);
      hydrateForm(latest.data);
      setSuccessMessage(`Reloaded latest category state (v${latest.data.version}).`);
    } catch (err) {
      setFormError(formatTaxonomyErrorMessage(err));
    }
  }

  async function handleLoadHistory() {
    if (!selected) {
      return;
    }
    if (showHistory) {
      setShowHistory(false);
      return;
    }
    setShowHistory(true);
    setHistoryLoading(true);
    setHistoryError(null);
    const token = historyGuardRef.current.begin();
    try {
      const result = await getCategoryHistory(selected.id, {
        ...clientOptions,
        signal: token.signal,
      });
      if (!token.isCurrent()) {
        return;
      }
      setHistoryEntries(result.data);
    } catch (err) {
      if (isAbortedError(err) || !token.isCurrent()) {
        return;
      }
      setHistoryError(formatTaxonomyErrorMessage(err));
    } finally {
      if (token.isCurrent()) {
        setHistoryLoading(false);
      }
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isReadOnly) {
      return;
    }
    resetFeedback();

    let normalizedCode: string;
    try {
      normalizedCode = normalizeTaxonomyCode(code, 'code');
    } catch (err) {
      setFieldError(err instanceof TaxonomyError ? err.message : 'Invalid category code.');
      return;
    }

    const trimmedEn = nameEn.trim();
    const trimmedUr = nameUr.trim();
    if (!trimmedEn || !trimmedUr) {
      setFieldError('Both English and Urdu category names are required.');
      return;
    }

    const trimmedDesc = description.trim();
    const nextParentId = parentId.trim().length > 0 ? parentId.trim() : null;

    setSubmitting(true);
    try {
      if (mode === 'create') {
        const created = await createCategory(
          {
            code: normalizedCode,
            nameEn: trimmedEn,
            nameUr: trimmedUr,
            description: trimmedDesc.length > 0 ? trimmedDesc : null,
            parentId: nextParentId,
          },
          generateIdempotencyKey(),
          clientOptions,
        );
        setSelected(created.data);
        hydrateForm(created.data);
        setMode('detail');
        setSuccessMessage(`Created category ${created.data.code} (v${created.data.version}).`);
        void loadCategories();
      } else if (mode === 'detail' && selected) {
        const patch: {
          expectedVersion: number;
          code?: string;
          nameEn?: string;
          nameUr?: string;
          description?: string | null;
          parentId?: string | null;
        } = { expectedVersion: selected.version };
        let changed = false;
        if (normalizedCode !== selected.code) {
          patch.code = normalizedCode;
          changed = true;
        }
        if (trimmedEn !== selected.nameEn) {
          patch.nameEn = trimmedEn;
          changed = true;
        }
        if (trimmedUr !== selected.nameUr) {
          patch.nameUr = trimmedUr;
          changed = true;
        }
        const descVal = trimmedDesc.length > 0 ? trimmedDesc : null;
        if (descVal !== selected.description) {
          patch.description = descVal;
          changed = true;
        }
        if (nextParentId !== selected.parentId) {
          patch.parentId = nextParentId;
          changed = true;
        }
        if (!changed) {
          setFieldError('No changes detected to save.');
          return;
        }

        const updated = await updateCategory(
          selected.id,
          patch,
          generateIdempotencyKey(),
          clientOptions,
        );
        setSelected(updated.data);
        hydrateForm(updated.data);
        setSuccessMessage(`Updated category ${updated.data.code} (v${updated.data.version}).`);
        void loadCategories();
      }
    } catch (err) {
      if (err instanceof TaxonomyApiError && err.taxonomyCode === 'VERSION_CONFLICT') {
        setVersionConflict(true);
      }
      setFormError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchive(reason: string) {
    if (!selected) {
      return;
    }
    setSubmitting(true);
    setFormError(null);
    setSuccessMessage(null);
    try {
      const archived = await archiveCategory(
        selected.id,
        { expectedVersion: selected.version, reason },
        generateIdempotencyKey(),
        clientOptions,
      );
      setSelected(archived.data);
      hydrateForm(archived.data);
      setConfirmArchive(false);
      setSuccessMessage(`Archived category ${archived.data.code} (v${archived.data.version}).`);
      void loadCategories();
    } catch (err) {
      if (err instanceof TaxonomyApiError && err.taxonomyCode === 'VERSION_CONFLICT') {
        setVersionConflict(true);
      }
      setFormError(formatTaxonomyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  function requestBackToList() {
    if (isDirty) {
      setPendingBackPrompt(true);
      return;
    }
    completeBackToList();
  }

  function completeBackToList() {
    resetFeedback();
    setPendingBackPrompt(false);
    setSelected(null);
    setShowHistory(false);
    setHistoryEntries([]);
    setMode('list');
    void loadCategories();
  }

  const hasFilters = search.trim().length > 0 || lifecycleFilter !== '' || rootsOnly;
  const startIndex = total === 0 ? 0 : offset + 1;
  const endIndex = Math.min(offset + items.length, total);

  if (mode === 'list' && authBlocked) {
    return (
      <TaxonomyAuthBlockedBanner
        message={listError ?? 'Authentication required.'}
        onRetry={() => void loadCategories()}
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
          onDiscard={completeBackToList}
          onKeepEditing={() => setPendingBackPrompt(false)}
        />
      )}

      {mode === 'list' && (
        <>
          <div className="border border-slate-200 bg-white rounded-lg p-4 flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
            <div className="flex flex-col sm:flex-row gap-3 flex-1 min-w-0">
              <label className="relative flex-1 min-w-0">
                <span className="sr-only">Search categories by code or name</span>
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setOffset(0);
                  }}
                  placeholder="Search category code, English or Urdu name"
                  className="w-full pl-9 pr-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                />
              </label>

              <label className="shrink-0">
                <span className="sr-only">Filter categories by status</span>
                <select
                  value={lifecycleFilter}
                  onChange={(e) => {
                    setLifecycleFilter(e.target.value as TaxonomyLifecycleStatus | '');
                    setOffset(0);
                  }}
                  className="w-full sm:w-36 px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                >
                  <option value="">All statuses</option>
                  <option value={TaxonomyLifecycleStatus.Active}>Active</option>
                  <option value={TaxonomyLifecycleStatus.Archived}>Archived</option>
                </select>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-slate-700 shrink-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rootsOnly}
                  onChange={(e) => {
                    setRootsOnly(e.target.checked);
                    setOffset(0);
                  }}
                  className="rounded border-slate-300"
                />
                <span>Roots only</span>
              </label>

              {hasFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setLifecycleFilter('');
                    setRootsOnly(false);
                    setOffset(0);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handleOpenCreate}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>New Category</span>
            </button>
          </div>

          <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4 whitespace-nowrap">Code / Hierarchy</th>
                  <th className="py-2.5 px-4">Category Name (EN / UR)</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Parent</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Version</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {loading && items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 px-4 text-center text-xs text-slate-500">
                      Loading categories…
                    </td>
                  </tr>
                ) : hierarchyRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 px-4 text-center">
                      <p className="text-sm font-medium text-slate-900">
                        {hasFilters ? 'No matching categories found' : 'No categories yet'}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Create a hierarchical product category (max depth {DEFAULT_MAX_HIERARCHY_DEPTH}).
                      </p>
                    </td>
                  </tr>
                ) : (
                  hierarchyRows.map(({ category, depth, parentLabel }) => (
                    <tr key={category.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-3 px-4 font-mono text-xs text-slate-900 whitespace-nowrap">
                        <span style={{ paddingLeft: `${depth * 14}px` }}>
                          {depth > 0 ? '└ ' : ''}
                          {category.code}
                        </span>
                      </td>
                      <td className="py-3 px-4 min-w-[200px]">
                        <div className="font-medium text-slate-900">{category.nameEn}</div>
                        <div dir="rtl" lang="ur" className="text-xs text-slate-600 mt-0.5 text-right">
                          {category.nameUr}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-slate-600 whitespace-nowrap">
                        {parentLabel ?? 'Root'}
                      </td>
                      <td
                        className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${getTaxonomyLifecycleClass(
                          category.lifecycleStatus,
                        )}`}
                      >
                        {formatTaxonomyLifecycleLabel(category.lifecycleStatus)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
                        v{category.version}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void handleSelect(category)}
                          className="px-3 py-1.5 text-xs font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                        >
                          Open
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <span className="font-mono tabular-nums">
                Showing {startIndex}–{endIndex} of {total}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={offset === 0 || loading}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={offset + PAGE_SIZE >= total || loading}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {(mode === 'create' || (mode === 'detail' && selected)) && (
        <div className="space-y-5">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="border border-slate-200 bg-white rounded-lg p-6 space-y-5"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-4">
              <h2 className="text-base font-semibold text-slate-900">
                {mode === 'create' ? 'Create product category' : 'Category details'}
              </h2>
              {selected && (
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {selected.id} · v{selected.version} · {formatTaxonomyLifecycleLabel(selected.lifecycleStatus)}
                </span>
              )}
            </div>

            {isReadOnly && (
              <div className="border border-slate-200 bg-slate-50 rounded-md p-3 text-xs text-slate-700">
                Archived categories are read-only and cannot be assigned to new products or modified.
              </div>
            )}

            {fieldError && (
              <div
                role="alert"
                className="border border-red-200 bg-red-50/60 rounded-md p-3 text-xs text-red-800"
              >
                {fieldError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Category code</span>
                <input
                  type="text"
                  required
                  disabled={isReadOnly || submitting}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="BEVERAGES-TEA"
                  className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  Parent category (max depth {DEFAULT_MAX_HIERARCHY_DEPTH})
                </span>
                <select
                  disabled={isReadOnly || submitting}
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                >
                  <option value="">None (Root category)</option>
                  {selectableParents.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.code} — {cat.nameEn}
                    </option>
                  ))}
                  {parentId && !selectableParents.some((c) => c.id === parentId) && (
                    <option value={parentId}>{parentId} (current)</option>
                  )}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Name (English)</span>
                <input
                  type="text"
                  dir="ltr"
                  required
                  disabled={isReadOnly || submitting}
                  value={nameEn}
                  onChange={(e) => setNameEn(e.target.value)}
                  placeholder="Tea & Infusions"
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Name (Urdu)</span>
                <input
                  type="text"
                  dir="rtl"
                  lang="ur"
                  required
                  disabled={isReadOnly || submitting}
                  value={nameUr}
                  onChange={(e) => setNameUr(e.target.value)}
                  placeholder="چائے اور قہوہ"
                  className="w-full px-3 py-2 text-sm text-right text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                />
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Description (optional)</span>
              <textarea
                rows={2}
                disabled={isReadOnly || submitting}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={requestBackToList}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer"
                >
                  Back to Categories
                </button>
                {selected && (
                  <button
                    type="button"
                    onClick={() => void handleLoadHistory()}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer"
                  >
                    {showHistory ? 'Hide History' : 'View History'}
                  </button>
                )}
              </div>
              {!isReadOnly && (
                <div className="flex flex-wrap items-center gap-2">
                  {selected && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setConfirmArchive(true)}
                      className="px-4 py-2 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md transition-colors cursor-pointer disabled:opacity-60"
                    >
                      Archive Category
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {submitting
                      ? 'Saving…'
                      : mode === 'create'
                        ? 'Create Category'
                        : 'Save Changes'}
                  </button>
                </div>
              )}
            </div>
          </form>

          {confirmArchive && selected && (
            <InlineConfirmPanel
              title={`Archive category ${selected.code}`}
              description="Archiving is non-destructive and read-only. It is blocked if active child categories or active products still reference this category."
              confirmLabel="Confirm Archive"
              requireReason
              submitting={submitting}
              onConfirm={handleArchive}
              onCancel={() => setConfirmArchive(false)}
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
