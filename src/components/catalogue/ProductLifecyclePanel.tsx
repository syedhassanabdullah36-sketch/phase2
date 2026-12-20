import { useState } from 'react';
import {
  isValidLifecycleTransition,
  ProductLifecycleStatus,
  type ProductRecord,
} from '../../shared/index.ts';
import { formatLifecycleLabel } from './ProductListPanel.tsx';

interface ProductLifecyclePanelProps {
  product: ProductRecord;
  submitting: boolean;
  onActivate: () => Promise<void>;
  onDeactivate: (
    targetStatus: ProductLifecycleStatus.Discontinued | ProductLifecycleStatus.Archived,
    reason: string,
  ) => Promise<void>;
}

export function ProductLifecyclePanel({
  product,
  submitting,
  onActivate,
  onDeactivate,
}: ProductLifecyclePanelProps) {
  const [pendingTarget, setPendingTarget] = useState<
    ProductLifecycleStatus.Discontinued | ProductLifecycleStatus.Archived | null
  >(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);

  const canActivate = isValidLifecycleTransition(
    product.lifecycleStatus,
    ProductLifecycleStatus.Active,
  );
  const canDiscontinue = isValidLifecycleTransition(
    product.lifecycleStatus,
    ProductLifecycleStatus.Discontinued,
  );
  const canArchive = isValidLifecycleTransition(
    product.lifecycleStatus,
    ProductLifecycleStatus.Archived,
  );

  async function handleConfirmDeactivate() {
    if (!pendingTarget) {
      return;
    }
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      setReasonError('A deactivation reason is required.');
      return;
    }
    setReasonError(null);
    await onDeactivate(pendingTarget, trimmed);
    setPendingTarget(null);
    setReason('');
  }

  return (
    <section className="border border-slate-200 bg-white rounded-lg p-6 space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-4">
        <h2 className="text-base font-semibold text-slate-900">Lifecycle management</h2>
        <span className="text-xs text-slate-600">
          Current status:{' '}
          <strong className="text-slate-900">
            {formatLifecycleLabel(product.lifecycleStatus)}
          </strong>{' '}
          · v{product.version}
        </span>
      </div>

      <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
        <div>
          <dt className="text-slate-500">Created</dt>
          <dd className="mt-1 font-mono tabular-nums text-slate-800">{product.createdAt}</dd>
          <dd className="text-slate-500 mt-0.5">By {product.createdBy}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Last updated</dt>
          <dd className="mt-1 font-mono tabular-nums text-slate-800">{product.updatedAt}</dd>
          <dd className="text-slate-500 mt-0.5">By {product.updatedBy}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Deactivated at</dt>
          <dd className="mt-1 font-mono tabular-nums text-slate-800">
            {product.deactivatedAt ?? '—'}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Deactivation reason</dt>
          <dd className="mt-1 text-slate-800">{product.deactivationReason ?? '—'}</dd>
        </div>
      </dl>

      {product.lifecycleStatus === ProductLifecycleStatus.Archived ? (
        <p className="text-xs text-slate-600">
          Archived is a terminal lifecycle state. History and product metadata remain permanently
          preserved and read-only.
        </p>
      ) : pendingTarget ? (
        <div className="border border-amber-200 bg-amber-50/50 rounded-md p-4 space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-amber-950">
              Confirm non-destructive transition to {formatLifecycleLabel(pendingTarget)}
            </h3>
            <p className="text-xs text-amber-900">
              {pendingTarget === ProductLifecycleStatus.Archived
                ? 'Archiving permanently marks this product read-only while keeping all historical records.'
                : 'Discontinuing deactivates this product without deleting its record or history. It can be reactivated later.'}
            </p>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-amber-950">Reason (required)</span>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Document why this lifecycle change is requested"
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-amber-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-600/20 focus:border-amber-700"
            />
          </label>

          {reasonError && <p className="text-xs text-red-700">{reasonError}</p>}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleConfirmDeactivate()}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {submitting
                ? 'Applying…'
                : `Confirm ${formatLifecycleLabel(pendingTarget)}`}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setPendingTarget(null);
                setReason('');
                setReasonError(null);
              }}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
          {canActivate && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void onActivate()}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              Activate Product
            </button>
          )}
          {canDiscontinue && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => setPendingTarget(ProductLifecycleStatus.Discontinued)}
              className="px-4 py-2 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              Discontinue Product
            </button>
          )}
          {canArchive && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => setPendingTarget(ProductLifecycleStatus.Archived)}
              className="px-4 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              Archive Product
            </button>
          )}
        </div>
      )}
    </section>
  );
}
