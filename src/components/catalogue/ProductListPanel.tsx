import { ChevronLeft, ChevronRight, Plus, Search, X } from 'lucide-react';
import {
  ProductClassification,
  ProductLifecycleStatus,
  type ProductRecord,
} from '../../shared/index.ts';

interface ProductListPanelProps {
  items: readonly ProductRecord[];
  total: number;
  limit: number;
  offset: number;
  loading: boolean;
  search: string;
  lifecycleFilter: ProductLifecycleStatus | '';
  classificationFilter: ProductClassification | '';
  onSearchChange: (value: string) => void;
  onLifecycleFilterChange: (value: ProductLifecycleStatus | '') => void;
  onClassificationFilterChange: (value: ProductClassification | '') => void;
  onClearFilters: () => void;
  onPageChange: (nextOffset: number) => void;
  onCreateClick: () => void;
  onSelectProduct: (product: ProductRecord) => void;
}

export function formatClassificationLabel(value: ProductClassification): string {
  switch (value) {
    case ProductClassification.CoreGoods:
      return 'Core goods';
    case ProductClassification.Packaging:
      return 'Packaging';
    case ProductClassification.Promotional:
      return 'Promotional';
    case ProductClassification.Other:
      return 'Other';
  }
}

export function formatLifecycleLabel(value: ProductLifecycleStatus): string {
  switch (value) {
    case ProductLifecycleStatus.Draft:
      return 'Draft';
    case ProductLifecycleStatus.Active:
      return 'Active';
    case ProductLifecycleStatus.Discontinued:
      return 'Discontinued';
    case ProductLifecycleStatus.Archived:
      return 'Archived';
  }
}

function getLifecycleTextClass(value: ProductLifecycleStatus): string {
  switch (value) {
    case ProductLifecycleStatus.Active:
      return 'text-emerald-700';
    case ProductLifecycleStatus.Discontinued:
      return 'text-amber-700';
    case ProductLifecycleStatus.Archived:
      return 'text-slate-500';
    case ProductLifecycleStatus.Draft:
      return 'text-slate-700';
  }
}

export function ProductListPanel({
  items,
  total,
  limit,
  offset,
  loading,
  search,
  lifecycleFilter,
  classificationFilter,
  onSearchChange,
  onLifecycleFilterChange,
  onClassificationFilterChange,
  onClearFilters,
  onPageChange,
  onCreateClick,
  onSelectProduct,
}: ProductListPanelProps) {
  const hasFilters =
    search.trim().length > 0 || lifecycleFilter !== '' || classificationFilter !== '';
  const startIndex = total === 0 ? 0 : offset + 1;
  const endIndex = Math.min(offset + items.length, total);
  const canPrev = offset > 0 && !loading;
  const canNext = offset + limit < total && !loading;

  return (
    <div className="space-y-4">
      <div className="border border-slate-200 bg-white rounded-lg p-4 flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
        <div className="flex flex-col sm:flex-row gap-3 flex-1 min-w-0">
          <label className="relative flex-1 min-w-0">
            <span className="sr-only">Search products by SKU or name</span>
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search SKU, English or Urdu name"
              className="w-full pl-9 pr-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </label>

          <label className="shrink-0">
            <span className="sr-only">Filter by lifecycle status</span>
            <select
              value={lifecycleFilter}
              onChange={(e) =>
                onLifecycleFilterChange(e.target.value as ProductLifecycleStatus | '')
              }
              className="w-full sm:w-40 px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            >
              <option value="">All statuses</option>
              {Object.values(ProductLifecycleStatus).map((status) => (
                <option key={status} value={status}>
                  {formatLifecycleLabel(status)}
                </option>
              ))}
            </select>
          </label>

          <label className="shrink-0">
            <span className="sr-only">Filter by classification</span>
            <select
              value={classificationFilter}
              onChange={(e) =>
                onClassificationFilterChange(e.target.value as ProductClassification | '')
              }
              className="w-full sm:w-44 px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            >
              <option value="">All classifications</option>
              {Object.values(ProductClassification).map((cls) => (
                <option key={cls} value={cls}>
                  {formatClassificationLabel(cls)}
                </option>
              ))}
            </select>
          </label>

          {hasFilters && (
            <button
              type="button"
              onClick={onClearFilters}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onCreateClick}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Product</span>
        </button>
      </div>

      <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
              <th className="py-2.5 px-4 whitespace-nowrap">SKU</th>
              <th className="py-2.5 px-4">Product Name (EN / UR)</th>
              <th className="py-2.5 px-4 whitespace-nowrap">Classification</th>
              <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
              <th className="py-2.5 px-4 whitespace-nowrap">Brand / Category</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Version</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-sm">
            {loading && items.length === 0 ? (
              Array.from({ length: 4 }).map((_, idx) => (
                <tr key={idx}>
                  <td className="py-3 px-4">
                    <div className="h-4 w-24 bg-slate-100 rounded" />
                  </td>
                  <td className="py-3 px-4">
                    <div className="h-4 w-44 bg-slate-100 rounded" />
                  </td>
                  <td className="py-3 px-4">
                    <div className="h-4 w-20 bg-slate-100 rounded" />
                  </td>
                  <td className="py-3 px-4">
                    <div className="h-4 w-20 bg-slate-100 rounded" />
                  </td>
                  <td className="py-3 px-4">
                    <div className="h-4 w-28 bg-slate-100 rounded" />
                  </td>
                  <td className="py-3 px-4">
                    <div className="h-4 w-8 ml-auto bg-slate-100 rounded" />
                  </td>
                  <td className="py-3 px-4">
                    <div className="h-4 w-12 ml-auto bg-slate-100 rounded" />
                  </td>
                </tr>
              ))
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-10 px-4 text-center">
                  <p className="text-sm font-medium text-slate-900">
                    {hasFilters ? 'No matching products found' : 'Catalogue is empty'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {hasFilters
                      ? 'Adjust your search query or filters to view matching records.'
                      : 'Create the first product to populate this tenant catalogue.'}
                  </p>
                  <div className="mt-4">
                    {hasFilters ? (
                      <button
                        type="button"
                        onClick={onClearFilters}
                        className="px-4 py-2 text-xs font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Clear Filters
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onCreateClick}
                        className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Create First Product
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              items.map((product) => (
                <tr key={product.id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-3 px-4 font-mono text-xs text-slate-900 whitespace-nowrap">
                    {product.sku}
                  </td>
                  <td className="py-3 px-4 min-w-[200px]">
                    <div className="font-medium text-slate-900">{product.nameEn}</div>
                    <div
                      dir="rtl"
                      lang="ur"
                      className="text-xs text-slate-600 mt-0.5 text-right"
                    >
                      {product.nameUr}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                    {formatClassificationLabel(product.classification)}
                  </td>
                  <td
                    className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${getLifecycleTextClass(
                      product.lifecycleStatus,
                    )}`}
                  >
                    {formatLifecycleLabel(product.lifecycleStatus)}
                  </td>
                  <td className="py-3 px-4 text-xs font-mono text-slate-600 whitespace-nowrap">
                    {product.brandId ?? '—'} · {product.categoryId ?? '—'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
                    v{product.version}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onSelectProduct(product)}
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
              disabled={!canPrev}
              onClick={() => onPageChange(Math.max(0, offset - limit))}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!canNext}
              onClick={() => onPageChange(offset + limit)}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
