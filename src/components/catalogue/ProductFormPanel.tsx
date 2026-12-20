import { useState, type FormEvent } from 'react';
import {
  CatalogueError,
  normalizeSku,
  ProductClassification,
  ProductLifecycleStatus,
  validateIdentifier,
  type ProductCreateInput,
  type ProductRecord,
  type ProductUpdateInput,
} from '../../shared/index.ts';
import { formatClassificationLabel } from './ProductListPanel.tsx';

interface ProductFormPanelProps {
  mode: 'create' | 'edit';
  initialProduct?: ProductRecord;
  submitting: boolean;
  errorMessage: string | null;
  versionConflict: boolean;
  onReloadLatest?: () => void;
  onCancel: () => void;
  onSubmitCreate?: (input: ProductCreateInput) => Promise<void>;
  onSubmitUpdate?: (input: ProductUpdateInput) => Promise<void>;
}

export function ProductFormPanel({
  mode,
  initialProduct,
  submitting,
  errorMessage,
  versionConflict,
  onReloadLatest,
  onCancel,
  onSubmitCreate,
  onSubmitUpdate,
}: ProductFormPanelProps) {
  const isReadOnly = initialProduct?.lifecycleStatus === ProductLifecycleStatus.Archived;

  const [sku, setSku] = useState(initialProduct?.sku ?? '');
  const [nameEn, setNameEn] = useState(initialProduct?.nameEn ?? '');
  const [nameUr, setNameUr] = useState(initialProduct?.nameUr ?? '');
  const [description, setDescription] = useState(initialProduct?.description ?? '');
  const [classification, setClassification] = useState<ProductClassification>(
    initialProduct?.classification ?? ProductClassification.CoreGoods,
  );
  const [brandId, setBrandId] = useState(initialProduct?.brandId ?? '');
  const [categoryId, setCategoryId] = useState(initialProduct?.categoryId ?? '');
  const [principalId, setPrincipalId] = useState(initialProduct?.principalId ?? '');
  const [supplierId, setSupplierId] = useState(initialProduct?.supplierId ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setValidationError(null);

    if (isReadOnly) {
      return;
    }

    let normalizedSku: string;
    try {
      normalizedSku = normalizeSku(sku);
    } catch (err) {
      setValidationError(err instanceof CatalogueError ? err.message : 'Invalid SKU format.');
      return;
    }

    const trimmedEn = nameEn.trim();
    const trimmedUr = nameUr.trim();
    if (!trimmedEn || !trimmedUr) {
      setValidationError('Both English and Urdu product names are required.');
      return;
    }

    const parseOptionalRef = (raw: string, label: string): string | null => {
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        return null;
      }
      return validateIdentifier(trimmed, label);
    };

    let refs: {
      brandId: string | null;
      categoryId: string | null;
      principalId: string | null;
      supplierId: string | null;
    };
    try {
      refs = {
        brandId: parseOptionalRef(brandId, 'brandId'),
        categoryId: parseOptionalRef(categoryId, 'categoryId'),
        principalId: parseOptionalRef(principalId, 'principalId'),
        supplierId: parseOptionalRef(supplierId, 'supplierId'),
      };
    } catch (err) {
      setValidationError(
        err instanceof CatalogueError ? err.message : 'Invalid reference identifier format.',
      );
      return;
    }

    const trimmedDesc = description.trim();

    if (mode === 'create' && onSubmitCreate) {
      await onSubmitCreate({
        sku: normalizedSku,
        nameEn: trimmedEn,
        nameUr: trimmedUr,
        description: trimmedDesc.length > 0 ? trimmedDesc : null,
        classification,
        brandId: refs.brandId,
        categoryId: refs.categoryId,
        principalId: refs.principalId,
        supplierId: refs.supplierId,
      });
      return;
    }

    if (mode === 'edit' && initialProduct && onSubmitUpdate) {
      const patch: {
        expectedVersion: number;
        sku?: string;
        nameEn?: string;
        nameUr?: string;
        description?: string | null;
        classification?: ProductClassification;
        brandId?: string | null;
        categoryId?: string | null;
        principalId?: string | null;
        supplierId?: string | null;
      } = {
        expectedVersion: initialProduct.version,
      };

      let hasFieldChange = false;
      if (normalizedSku !== initialProduct.sku) {
        patch.sku = normalizedSku;
        hasFieldChange = true;
      }
      if (trimmedEn !== initialProduct.nameEn) {
        patch.nameEn = trimmedEn;
        hasFieldChange = true;
      }
      if (trimmedUr !== initialProduct.nameUr) {
        patch.nameUr = trimmedUr;
        hasFieldChange = true;
      }
      const nextDesc = trimmedDesc.length > 0 ? trimmedDesc : null;
      if (nextDesc !== initialProduct.description) {
        patch.description = nextDesc;
        hasFieldChange = true;
      }
      if (classification !== initialProduct.classification) {
        patch.classification = classification;
        hasFieldChange = true;
      }
      if (refs.brandId !== initialProduct.brandId) {
        patch.brandId = refs.brandId;
        hasFieldChange = true;
      }
      if (refs.categoryId !== initialProduct.categoryId) {
        patch.categoryId = refs.categoryId;
        hasFieldChange = true;
      }
      if (refs.principalId !== initialProduct.principalId) {
        patch.principalId = refs.principalId;
        hasFieldChange = true;
      }
      if (refs.supplierId !== initialProduct.supplierId) {
        patch.supplierId = refs.supplierId;
        hasFieldChange = true;
      }

      if (!hasFieldChange) {
        setValidationError('No changes detected to save.');
        return;
      }

      await onSubmitUpdate(patch);
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="border border-slate-200 bg-white rounded-lg p-6 space-y-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-4">
        <h2 className="text-base font-semibold text-slate-900">
          {mode === 'create' ? 'Create product' : 'Edit product details'}
        </h2>
        {mode === 'edit' && initialProduct && (
          <span className="text-xs font-mono tabular-nums text-slate-500">
            Version v{initialProduct.version}
          </span>
        )}
      </div>

      {isReadOnly && (
        <div className="border border-slate-200 bg-slate-50 rounded-md p-3 text-xs text-slate-700">
          This product is archived and read-only. Fields cannot be modified.
        </div>
      )}

      {validationError && (
        <div className="border border-red-200 bg-red-50/60 rounded-md p-3 text-xs text-red-800">
          {validationError}
        </div>
      )}

      {errorMessage && (
        <div className="border border-red-200 bg-red-50/60 rounded-md p-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-red-800">{errorMessage}</p>
          {versionConflict && onReloadLatest && (
            <button
              type="button"
              onClick={onReloadLatest}
              className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Reload Latest Version
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">SKU (normalized by API)</span>
          <input
            type="text"
            dir="ltr"
            required
            disabled={isReadOnly || submitting}
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            placeholder="TEA-PACK-250G"
            className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Classification</span>
          <select
            disabled={isReadOnly || submitting}
            value={classification}
            onChange={(e) => setClassification(e.target.value as ProductClassification)}
            className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
          >
            {Object.values(ProductClassification).map((cls) => (
              <option key={cls} value={cls}>
                {formatClassificationLabel(cls)}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Product name (English)</span>
          <input
            type="text"
            dir="ltr"
            required
            disabled={isReadOnly || submitting}
            value={nameEn}
            onChange={(e) => setNameEn(e.target.value)}
            placeholder="Black Tea 250g"
            className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Product name (Urdu)</span>
          <input
            type="text"
            dir="rtl"
            lang="ur"
            required
            disabled={isReadOnly || submitting}
            value={nameUr}
            onChange={(e) => setNameUr(e.target.value)}
            placeholder="کالی چائے 250 گرام"
            className="w-full px-3 py-2 text-sm text-right text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
          />
        </label>
      </div>

      <label className="block space-y-1.5">
        <span className="text-xs font-medium text-slate-700">Description (optional)</span>
        <textarea
          rows={3}
          disabled={isReadOnly || submitting}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Concise catalogue description"
          className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
        />
      </label>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Brand ID</span>
          <input
            type="text"
            dir="ltr"
            disabled={isReadOnly || submitting}
            value={brandId}
            onChange={(e) => setBrandId(e.target.value)}
            placeholder="Optional"
            className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Category ID</span>
          <input
            type="text"
            dir="ltr"
            disabled={isReadOnly || submitting}
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            placeholder="Optional"
            className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Principal ID</span>
          <input
            type="text"
            dir="ltr"
            disabled={isReadOnly || submitting}
            value={principalId}
            onChange={(e) => setPrincipalId(e.target.value)}
            placeholder="Optional"
            className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Supplier ID</span>
          <input
            type="text"
            dir="ltr"
            disabled={isReadOnly || submitting}
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            placeholder="Optional"
            className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-slate-200">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer whitespace-nowrap"
        >
          Back to List
        </button>
        {!isReadOnly && (
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            {submitting
              ? 'Saving…'
              : mode === 'create'
                ? 'Create Product'
                : 'Save Changes'}
          </button>
        )}
      </div>
    </form>
  );
}
