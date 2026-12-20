import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  ApiErrorCode,
  ProductLifecycleStatus,
  type ProductClassification,
  type ProductCreateInput,
  type ProductRecord,
  type ProductUpdateInput,
} from '../../shared/index.ts';
import {
  CatalogueApiError,
  createCatalogueProduct,
  deactivateCatalogueProduct,
  formatCatalogueErrorMessage,
  generateIdempotencyKey,
  getCatalogueProduct,
  listCatalogueProducts,
  updateCatalogueProduct,
} from '../../services/catalogueClient.ts';
import type { TaxonomyClientOptions } from '../../services/taxonomyClient.ts';
import { ProductListPanel } from './ProductListPanel.tsx';
import { ProductFormPanel } from './ProductFormPanel.tsx';
import { ProductLifecyclePanel } from './ProductLifecyclePanel.tsx';
import { CategoriesPanel } from './CategoriesPanel.tsx';
import { UnitsPanel } from './UnitsPanel.tsx';
import { PackagingPanel } from './PackagingPanel.tsx';
import { BarcodesPanel } from './BarcodesPanel.tsx';
import { UnsavedChangesBanner } from './taxonomyUiHelpers.tsx';

type CatalogueMode = 'list' | 'create' | 'detail';
export type CatalogueTab = 'products' | 'categories' | 'units' | 'packaging' | 'barcodes';

const CATALOGUE_TABS: readonly { readonly id: CatalogueTab; readonly label: string }[] = [
  { id: 'products', label: 'Products' },
  { id: 'categories', label: 'Categories' },
  { id: 'units', label: 'Units & Conversions' },
  { id: 'packaging', label: 'Packaging' },
  { id: 'barcodes', label: 'Barcodes' },
];

const PAGE_SIZE = 20;

export interface CatalogueViewProps {
  readonly initialTab?: CatalogueTab;
  readonly contextKey?: string;
  readonly clientOptions?: TaxonomyClientOptions;
}

export function CatalogueView({
  initialTab = 'products',
  contextKey = 'default',
  clientOptions,
}: CatalogueViewProps = {}) {
  const [activeTab, setActiveTab] = useState<CatalogueTab>(initialTab);
  const [pendingTab, setPendingTab] = useState<CatalogueTab | null>(null);
  const [panelDirty, setPanelDirty] = useState(false);

  const [mode, setMode] = useState<CatalogueMode>('list');
  const [items, setItems] = useState<readonly ProductRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);

  const [search, setSearch] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState<ProductLifecycleStatus | ''>('');
  const [classificationFilter, setClassificationFilter] = useState<ProductClassification | ''>('');

  const [loading, setLoading] = useState(true);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedProduct, setSelectedProduct] = useState<ProductRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [versionConflict, setVersionConflict] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [formVersionKey, setFormVersionKey] = useState(0);

  useEffect(() => {
    setItems([]);
    setTotal(0);
    setOffset(0);
    setSelectedProduct(null);
    setMode('list');
    setAuthBlocked(false);
    setListError(null);
    setFormError(null);
    setSuccessMessage(null);
    setPanelDirty(false);
    setPendingTab(null);
  }, [contextKey]);

  const handleDirtyChange = useCallback((dirty: boolean) => {
    setPanelDirty(dirty);
  }, []);

  function requestTabSwitch(nextTab: CatalogueTab) {
    if (nextTab === activeTab) {
      return;
    }
    if (panelDirty) {
      setPendingTab(nextTab);
      return;
    }
    setActiveTab(nextTab);
    setPendingTab(null);
  }

  function handleTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % CATALOGUE_TABS.length;
    else if (e.key === 'ArrowLeft')
      nextIndex = (index - 1 + CATALOGUE_TABS.length) % CATALOGUE_TABS.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = CATALOGUE_TABS.length - 1;
    if (nextIndex !== null) {
      e.preventDefault();
      requestTabSwitch(CATALOGUE_TABS[nextIndex].id);
    }
  }

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setListError(null);
    setAuthBlocked(false);
    try {
      const result = await listCatalogueProducts({
        search: search.trim() || undefined,
        lifecycleStatus: lifecycleFilter || undefined,
        classification: classificationFilter || undefined,
        limit: PAGE_SIZE,
        offset,
      });
      setItems(result.data.items);
      setTotal(result.data.total);
    } catch (err) {
      if (err instanceof CatalogueApiError && err.apiCode === ApiErrorCode.Unauthorized) {
        setAuthBlocked(true);
      }
      setListError(formatCatalogueErrorMessage(err));
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [search, lifecycleFilter, classificationFilter, offset]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  function resetFeedback() {
    setFormError(null);
    setVersionConflict(false);
    setSuccessMessage(null);
  }

  function handleSearchChange(value: string) {
    setSearch(value);
    setOffset(0);
  }

  function handleLifecycleFilterChange(value: ProductLifecycleStatus | '') {
    setLifecycleFilter(value);
    setOffset(0);
  }

  function handleClassificationFilterChange(value: ProductClassification | '') {
    setClassificationFilter(value);
    setOffset(0);
  }

  function handleClearFilters() {
    setSearch('');
    setLifecycleFilter('');
    setClassificationFilter('');
    setOffset(0);
  }

  function handleOpenCreate() {
    resetFeedback();
    setSelectedProduct(null);
    setMode('create');
  }

  async function handleSelectProduct(product: ProductRecord) {
    resetFeedback();
    setSelectedProduct(product);
    setFormVersionKey((k) => k + 1);
    setMode('detail');

    try {
      const latest = await getCatalogueProduct(product.id);
      setSelectedProduct(latest.data);
      setFormVersionKey((k) => k + 1);
    } catch (err) {
      setFormError(formatCatalogueErrorMessage(err));
    }
  }

  async function handleReloadLatest() {
    if (!selectedProduct) {
      return;
    }
    resetFeedback();
    try {
      const latest = await getCatalogueProduct(selectedProduct.id);
      setSelectedProduct(latest.data);
      setFormVersionKey((k) => k + 1);
      setSuccessMessage(`Reloaded latest server state (v${latest.data.version}).`);
    } catch (err) {
      setFormError(formatCatalogueErrorMessage(err));
    }
  }

  async function handleCreateSubmit(input: ProductCreateInput) {
    setSubmitting(true);
    resetFeedback();
    try {
      const created = await createCatalogueProduct(input, generateIdempotencyKey());
      setSelectedProduct(created.data);
      setFormVersionKey((k) => k + 1);
      setMode('detail');
      setSuccessMessage(`Created product ${created.data.sku} (v${created.data.version}).`);
      void loadProducts();
    } catch (err) {
      setFormError(formatCatalogueErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateSubmit(input: ProductUpdateInput) {
    if (!selectedProduct) {
      return;
    }
    setSubmitting(true);
    resetFeedback();
    try {
      const updated = await updateCatalogueProduct(
        selectedProduct.id,
        input,
        generateIdempotencyKey(),
      );
      setSelectedProduct(updated.data);
      setFormVersionKey((k) => k + 1);
      setSuccessMessage(`Updated product ${updated.data.sku} (v${updated.data.version}).`);
      void loadProducts();
    } catch (err) {
      if (err instanceof CatalogueApiError && err.catalogueCode === 'VERSION_CONFLICT') {
        setVersionConflict(true);
      }
      setFormError(formatCatalogueErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleActivate() {
    if (!selectedProduct) {
      return;
    }
    await handleUpdateSubmit({
      expectedVersion: selectedProduct.version,
      lifecycleStatus: ProductLifecycleStatus.Active,
    });
  }

  async function handleDeactivate(
    targetStatus: ProductLifecycleStatus.Discontinued | ProductLifecycleStatus.Archived,
    reason: string,
  ) {
    if (!selectedProduct) {
      return;
    }
    setSubmitting(true);
    resetFeedback();
    try {
      const updated = await deactivateCatalogueProduct(
        selectedProduct.id,
        {
          expectedVersion: selectedProduct.version,
          targetStatus,
          reason,
        },
        generateIdempotencyKey(),
      );
      setSelectedProduct(updated.data);
      setFormVersionKey((k) => k + 1);
      setSuccessMessage(
        `Product ${updated.data.sku} moved to ${updated.data.lifecycleStatus} (v${updated.data.version}).`,
      );
      void loadProducts();
    } catch (err) {
      if (err instanceof CatalogueApiError && err.catalogueCode === 'VERSION_CONFLICT') {
        setVersionConflict(true);
      }
      setFormError(formatCatalogueErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  function handleBackToList() {
    resetFeedback();
    setSelectedProduct(null);
    setMode('list');
    void loadProducts();
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Product catalogue</h1>
        <p className="text-sm text-slate-600 max-w-2xl">
          Deterministic tenant-scoped catalogue and taxonomy management backed by{' '}
          <span className="font-mono text-xs text-slate-800">/api/catalogue/*</span> with bilingual
          English and Urdu names, exact BigInt rational conversions, packaging ratios, and strict
          barcode validation.
        </p>
      </header>

      <div
        role="tablist"
        aria-label="Catalogue sections"
        className="border-b border-slate-200 flex flex-wrap gap-1 overflow-x-auto"
      >
        {CATALOGUE_TABS.map((tab, index) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`catalogue-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`catalogue-panel-${tab.id}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => requestTabSwitch(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
              className={`px-4 py-2.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                isSelected
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {pendingTab && (
        <UnsavedChangesBanner
          onDiscard={() => {
            setPanelDirty(false);
            setActiveTab(pendingTab);
            setPendingTab(null);
          }}
          onKeepEditing={() => setPendingTab(null)}
        />
      )}

      {activeTab === 'products' && (
        <div
          id="catalogue-panel-products"
          role="tabpanel"
          aria-labelledby="catalogue-tab-products"
          className="space-y-6"
        >
          {successMessage && (
            <div
              role="status"
              className="border border-emerald-200 bg-emerald-50/70 rounded-md px-4 py-3 text-xs text-emerald-900"
            >
              {successMessage}
            </div>
          )}

          {mode === 'list' && authBlocked && (
            <div
              role="alert"
              className="border border-amber-200 bg-amber-50/60 rounded-lg p-6 space-y-3"
            >
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-amber-950">
                  Authentication required by Catalogue API
                </h2>
                <p className="text-sm text-amber-900 max-w-2xl">{listError}</p>
                <p className="text-xs text-amber-800 max-w-2xl">
                  To preserve security safeguards, this interface does not fabricate user identities,
                  trust client-supplied tenant headers, or substitute mock product records. Connect the
                  verified main-project authentication middleware to enable live catalogue operations.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadProducts()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Retry API Check</span>
              </button>
            </div>
          )}

          {mode === 'list' && !authBlocked && listError && (
            <div
              role="alert"
              className="border border-red-200 bg-red-50/60 rounded-lg p-5 flex flex-wrap items-center justify-between gap-3"
            >
              <p className="text-sm text-red-800">{listError}</p>
              <button
                type="button"
                onClick={() => void loadProducts()}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                Retry
              </button>
            </div>
          )}

          {mode === 'list' && !authBlocked && (
            <ProductListPanel
              items={items}
              total={total}
              limit={PAGE_SIZE}
              offset={offset}
              loading={loading}
              search={search}
              lifecycleFilter={lifecycleFilter}
              classificationFilter={classificationFilter}
              onSearchChange={handleSearchChange}
              onLifecycleFilterChange={handleLifecycleFilterChange}
              onClassificationFilterChange={handleClassificationFilterChange}
              onClearFilters={handleClearFilters}
              onPageChange={setOffset}
              onCreateClick={handleOpenCreate}
              onSelectProduct={(p) => void handleSelectProduct(p)}
            />
          )}

          {mode === 'create' && (
            <ProductFormPanel
              key="create-form"
              mode="create"
              submitting={submitting}
              errorMessage={formError}
              versionConflict={false}
              onCancel={handleBackToList}
              onSubmitCreate={handleCreateSubmit}
            />
          )}

          {mode === 'detail' && selectedProduct && (
            <div className="space-y-6">
              <ProductFormPanel
                key={`${selectedProduct.id}-${selectedProduct.version}-${formVersionKey}`}
                mode="edit"
                initialProduct={selectedProduct}
                submitting={submitting}
                errorMessage={formError}
                versionConflict={versionConflict}
                onReloadLatest={() => void handleReloadLatest()}
                onCancel={handleBackToList}
                onSubmitUpdate={handleUpdateSubmit}
              />

              <ProductLifecyclePanel
                product={selectedProduct}
                submitting={submitting}
                onActivate={handleActivate}
                onDeactivate={handleDeactivate}
              />
            </div>
          )}
        </div>
      )}

      {activeTab === 'categories' && (
        <div
          id="catalogue-panel-categories"
          role="tabpanel"
          aria-labelledby="catalogue-tab-categories"
        >
          <CategoriesPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            onDirtyChange={handleDirtyChange}
          />
        </div>
      )}

      {activeTab === 'units' && (
        <div id="catalogue-panel-units" role="tabpanel" aria-labelledby="catalogue-tab-units">
          <UnitsPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            onDirtyChange={handleDirtyChange}
          />
        </div>
      )}

      {activeTab === 'packaging' && (
        <div
          id="catalogue-panel-packaging"
          role="tabpanel"
          aria-labelledby="catalogue-tab-packaging"
        >
          <PackagingPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            onDirtyChange={handleDirtyChange}
          />
        </div>
      )}

      {activeTab === 'barcodes' && (
        <div
          id="catalogue-panel-barcodes"
          role="tabpanel"
          aria-labelledby="catalogue-tab-barcodes"
        >
          <BarcodesPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            onDirtyChange={handleDirtyChange}
          />
        </div>
      )}
    </div>
  );
}
