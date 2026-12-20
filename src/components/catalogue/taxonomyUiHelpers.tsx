/**
 * Shared pure UI helpers and accessible inline feedback components for P3.2
 * Product Taxonomy panels. Reuses existing Tailwind slate/white design tokens.
 */

import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  BarcodeSymbology,
  computeGtinCheckDigit,
  DEFAULT_MAX_HIERARCHY_DEPTH,
  RoundingMode,
  TaxonomyLifecycleStatus,
  UnitDimension,
  validateGtinCheckDigit,
  type CategoryRecord,
  type GtinSymbology,
  type SerializedRational,
  type TaxonomyHistoryEntry,
} from '../../shared/index.ts';

export interface CategoryHierarchyRow {
  readonly category: CategoryRecord;
  readonly depth: number;
  readonly parentLabel: string | null;
}

/**
 * Deterministically order categories into an indented hierarchy list.
 * Protects against partial pages (parent not loaded) and unexpected cycles.
 */
export function buildCategoryHierarchyRows(
  items: readonly CategoryRecord[],
): readonly CategoryHierarchyRow[] {
  const byId = new Map<string, CategoryRecord>();
  const childrenByParent = new Map<string | null, CategoryRecord[]>();

  for (const item of items) {
    byId.set(item.id, item);
  }

  for (const item of items) {
    const key = item.parentId && byId.has(item.parentId) ? item.parentId : null;
    const bucket = childrenByParent.get(key) ?? [];
    bucket.push(item);
    childrenByParent.set(key, bucket);
  }

  for (const bucket of childrenByParent.values()) {
    bucket.sort((a, b) => a.code.localeCompare(b.code));
  }

  const rows: CategoryHierarchyRow[] = [];
  const visited = new Set<string>();

  function visit(node: CategoryRecord, depth: number): void {
    if (visited.has(node.id)) {
      return;
    }
    visited.add(node.id);
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    rows.push({
      category: node,
      depth: Math.min(depth, DEFAULT_MAX_HIERARCHY_DEPTH),
      parentLabel: parent ? `${parent.code} (${parent.nameEn})` : node.parentId,
    });
    const children = childrenByParent.get(node.id) ?? [];
    for (const child of children) {
      visit(child, depth + 1);
    }
  }

  const roots = childrenByParent.get(null) ?? [];
  for (const root of roots) {
    visit(root, 0);
  }

  // Ensure any cyclic orphans still appear instead of silently vanishing.
  for (const item of items) {
    if (!visited.has(item.id)) {
      visit(item, 0);
    }
  }

  return rows;
}

/** Format an exact SerializedRational without ever converting to JS `number`. */
export function formatRationalDisplay(rational: SerializedRational): string {
  if (rational.denominator === '1') {
    return rational.numerator;
  }
  return `${rational.numerator} / ${rational.denominator}`;
}

export function formatTaxonomyLifecycleLabel(status: TaxonomyLifecycleStatus): string {
  return status === TaxonomyLifecycleStatus.Active ? 'Active' : 'Archived';
}

export function getTaxonomyLifecycleClass(status: TaxonomyLifecycleStatus): string {
  return status === TaxonomyLifecycleStatus.Active ? 'text-emerald-700' : 'text-slate-500';
}

export function formatDimensionLabel(dimension: UnitDimension): string {
  switch (dimension) {
    case UnitDimension.Count:
      return 'Count';
    case UnitDimension.Mass:
      return 'Mass';
    case UnitDimension.Volume:
      return 'Volume';
    case UnitDimension.Length:
      return 'Length';
    case UnitDimension.Area:
      return 'Area';
  }
}

export function formatRoundingModeLabel(mode: RoundingMode): string {
  switch (mode) {
    case RoundingMode.HalfUp:
      return 'HALF_UP (ties away from zero)';
    case RoundingMode.Floor:
      return 'FLOOR (towards negative infinity)';
    case RoundingMode.Trunc:
      return 'TRUNC (towards zero)';
  }
}

export function formatSymbologyLabel(symbology: BarcodeSymbology): string {
  switch (symbology) {
    case BarcodeSymbology.Ean8:
      return 'EAN-8 (8 digits, GTIN Mod-10)';
    case BarcodeSymbology.Ean13:
      return 'EAN-13 (13 digits, GTIN Mod-10)';
    case BarcodeSymbology.UpcA:
      return 'UPC-A (12 digits, GTIN Mod-10)';
    case BarcodeSymbology.Itf14:
      return 'ITF-14 (14 digits, GTIN Mod-10)';
    case BarcodeSymbology.Code128:
      return 'CODE128 (1–80 printable ASCII)';
    case BarcodeSymbology.Gs1_128:
      return 'GS1-128 (syntax-only, 1–80 non-space ASCII)';
    case BarcodeSymbology.Internal:
      return 'INTERNAL (3–64 alphanumeric, uppercase folded)';
  }
}

export function getSymbologyHint(symbology: BarcodeSymbology): string {
  switch (symbology) {
    case BarcodeSymbology.Ean8:
      return 'Exactly 8 ASCII digits with GS1 Modulo-10 check digit. Leading zeros are preserved verbatim; whitespace is rejected.';
    case BarcodeSymbology.Ean13:
      return 'Exactly 13 ASCII digits with GS1 Modulo-10 check digit. Distinct from UPC-A (12 digits). Leading zeros preserved verbatim.';
    case BarcodeSymbology.UpcA:
      return 'Exactly 12 ASCII digits with GS1 Modulo-10 check digit. Stored independently from EAN-13. Leading zeros preserved verbatim.';
    case BarcodeSymbology.Itf14:
      return 'Exactly 14 ASCII digits with GS1 Modulo-10 check digit. Leading zeros preserved verbatim; whitespace is rejected.';
    case BarcodeSymbology.Code128:
      return '1–80 printable ASCII characters, case-sensitive, no leading/trailing spaces, no control characters, no GTIN check digit.';
    case BarcodeSymbology.Gs1_128:
      return 'Syntactic check only: 1–80 printable non-whitespace ASCII characters (no FNC1/control chars). Does NOT parse GS1 Application Identifiers or render barcodes.';
    case BarcodeSymbology.Internal:
      return '3–64 ASCII alphanumeric characters (may include ".", "_", "-"). No whitespace; folded to uppercase while preserving leading zeros.';
  }
}

const GTIN_EXPECTED_LENGTHS: Partial<Record<BarcodeSymbology, number>> = {
  [BarcodeSymbology.Ean8]: 8,
  [BarcodeSymbology.Ean13]: 13,
  [BarcodeSymbology.UpcA]: 12,
  [BarcodeSymbology.Itf14]: 14,
};

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const DIGITS_ONLY_PATTERN = /^\d+$/;
const CODE128_PATTERN = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const GS1_128_PATTERN = /^[\x21-\x7E]{1,80}$/;
const INTERNAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

/**
 * Pure client-side preflight validator mirroring P3.2.6 strict no-trim barcode
 * rules. Backend validation remains strictly authoritative.
 */
export function validateStrictBarcodeInput(
  raw: string,
  symbology: BarcodeSymbology,
): { readonly valid: true } | { readonly valid: false; readonly message: string } {
  if (raw.length === 0) {
    return { valid: false, message: 'Barcode value is required.' };
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return { valid: false, message: 'Barcode value cannot contain control characters.' };
  }

  const gtinLength = GTIN_EXPECTED_LENGTHS[symbology];
  if (gtinLength !== undefined) {
    if (!DIGITS_ONLY_PATTERN.test(raw)) {
      return {
        valid: false,
        message: `${symbology} must contain ASCII digits (0–9) only with no whitespace.`,
      };
    }
    if (raw.length !== gtinLength) {
      return {
        valid: false,
        message: `${symbology} must be exactly ${gtinLength} digits (received ${raw.length}).`,
      };
    }
    if (!validateGtinCheckDigit(raw, symbology as GtinSymbology)) {
      const expected = computeGtinCheckDigit(raw.slice(0, -1));
      return {
        valid: false,
        message: `Invalid ${symbology} GS1 Modulo-10 check digit (expected trailing digit "${expected}").`,
      };
    }
    return { valid: true };
  }

  if (symbology === BarcodeSymbology.Code128) {
    if (raw.length > 80 || !CODE128_PATTERN.test(raw)) {
      return {
        valid: false,
        message: 'CODE128 must be 1–80 printable ASCII characters without leading or trailing spaces.',
      };
    }
    return { valid: true };
  }

  if (symbology === BarcodeSymbology.Gs1_128) {
    if (!GS1_128_PATTERN.test(raw)) {
      return {
        valid: false,
        message: 'GS1-128 must be 1–80 printable non-whitespace ASCII characters with no control chars.',
      };
    }
    return { valid: true };
  }

  if (!INTERNAL_PATTERN.test(raw)) {
    return {
      valid: false,
      message: 'INTERNAL barcode must be 3–64 alphanumeric characters (".", "_", "-" allowed, no spaces).',
    };
  }
  return { valid: true };
}

/** Validate strictly positive base-10 integer string without JS `number` coercion. */
export function validatePositiveIntegerString(
  raw: string,
  fieldLabel: string,
): { readonly valid: true; readonly value: string } | { readonly valid: false; readonly message: string } {
  if (raw.length === 0 || !DIGITS_ONLY_PATTERN.test(raw)) {
    return {
      valid: false,
      message: `${fieldLabel} must contain digits only (0–9, no decimals, signs, or spaces).`,
    };
  }
  if (BigInt(raw) <= 0n) {
    return {
      valid: false,
      message: `${fieldLabel} must be strictly greater than zero.`,
    };
  }
  return { valid: true, value: raw };
}

export function TaxonomyAuthBlockedBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="border border-amber-200 bg-amber-50/60 rounded-lg p-6 space-y-3"
    >
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-amber-950">
          Authentication required by Catalogue Taxonomy API
        </h2>
        <p className="text-sm text-amber-900 max-w-2xl">{message}</p>
        <p className="text-xs text-amber-800 max-w-2xl">
          This interface fails closed and does not fabricate user identities, inject client-supplied
          tenant headers, or substitute mock records. Connect verified server-side authentication
          middleware to enable live taxonomy operations.
        </p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap"
      >
        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Retry API Check</span>
      </button>
    </div>
  );
}

export function TaxonomyFeedbackBanner({
  successMessage,
  errorMessage,
  versionConflict,
  onReloadLatest,
}: {
  successMessage?: string | null;
  errorMessage?: string | null;
  versionConflict?: boolean;
  onReloadLatest?: () => void;
}) {
  return (
    <>
      {successMessage && (
        <div
          role="status"
          aria-live="polite"
          className="border border-emerald-200 bg-emerald-50/70 rounded-md px-4 py-3 text-xs text-emerald-900"
        >
          {successMessage}
        </div>
      )}
      {errorMessage && (
        <div
          role="alert"
          className="border border-red-200 bg-red-50/60 rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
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
    </>
  );
}

export function InlineConfirmPanel({
  title,
  description,
  confirmLabel,
  requireReason,
  reasonLabel = 'Reason (required)',
  reasonPlaceholder = 'Document why this change is requested',
  submitting,
  extraContent,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  requireReason: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  submitting: boolean;
  extraContent?: React.ReactNode;
  onConfirm: (reason: string) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const inputId = 'inline-confirm-reason';
  const errorId = 'inline-confirm-reason-error';

  async function handleConfirm() {
    if (requireReason && reason.trim().length === 0) {
      setReasonError('A reason is required to complete this action.');
      return;
    }
    setReasonError(null);
    await onConfirm(reason.trim());
  }

  return (
    <div
      role="region"
      aria-label={title}
      className="border border-amber-200 bg-amber-50/50 rounded-md p-4 space-y-3"
    >
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-amber-950">{title}</h3>
        <p className="text-xs text-amber-900">{description}</p>
      </div>

      {extraContent}

      {requireReason && (
        <div className="space-y-1">
          <label htmlFor={inputId} className="block text-xs font-medium text-amber-950">
            {reasonLabel}
          </label>
          <input
            id={inputId}
            type="text"
            value={reason}
            disabled={submitting}
            aria-invalid={reasonError !== null}
            aria-describedby={reasonError ? errorId : undefined}
            onChange={(e) => {
              setReason(e.target.value);
              if (reasonError) {
                setReasonError(null);
              }
            }}
            placeholder={reasonPlaceholder}
            className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-amber-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-600/20 focus:border-amber-700"
          />
          {reasonError && (
            <p id={errorId} role="alert" className="text-xs text-red-700">
              {reasonError}
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleConfirm()}
          className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
        >
          {submitting ? 'Applying…' : confirmLabel}
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={onCancel}
          className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function TaxonomyHistorySection({
  title = 'Append-only audit history',
  entries,
  loading,
  error,
}: {
  title?: string;
  entries: readonly TaxonomyHistoryEntry[];
  loading: boolean;
  error: string | null;
}) {
  return (
    <section
      aria-label={title}
      className="border border-slate-200 bg-white rounded-lg p-5 space-y-3"
    >
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      {loading ? (
        <p className="text-xs text-slate-500">Loading history…</p>
      ) : error ? (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      ) : entries.length === 0 ? (
        <p className="text-xs text-slate-500">No history entries recorded.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                <th className="py-2 px-3 whitespace-nowrap">Version</th>
                <th className="py-2 px-3 whitespace-nowrap">Event</th>
                <th className="py-2 px-3 whitespace-nowrap">Actor</th>
                <th className="py-2 px-3 whitespace-nowrap">Occurred At</th>
                <th className="py-2 px-3">Summary &amp; Changes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="py-2 px-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    v{entry.version}
                  </td>
                  <td className="py-2 px-3 font-mono text-slate-700 whitespace-nowrap">
                    {entry.eventType}
                  </td>
                  <td className="py-2 px-3 font-mono text-slate-700 whitespace-nowrap">
                    {entry.actorId}
                  </td>
                  <td className="py-2 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                    {entry.occurredAt}
                  </td>
                  <td className="py-2 px-3 text-slate-800">
                    <div>{entry.summary}</div>
                    {entry.changes.length > 0 && (
                      <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-slate-500">
                        {entry.changes.map((ch) => (
                          <li key={`${entry.id}-${ch.field}`}>
                            {ch.field}: {String(ch.previousValue)} → {String(ch.nextValue)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function UnsavedChangesBanner({
  onDiscard,
  onKeepEditing,
}: {
  onDiscard: () => void;
  onKeepEditing: () => void;
}) {
  return (
    <div
      role="alert"
      className="border border-amber-300 bg-amber-50 rounded-md p-4 flex flex-wrap items-center justify-between gap-3"
    >
      <p className="text-xs text-amber-950 font-medium">
        You have unsaved changes. Discard your edits and continue?
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onDiscard}
          className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap"
        >
          Discard Changes
        </button>
        <button
          type="button"
          onClick={onKeepEditing}
          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
        >
          Keep Editing
        </button>
      </div>
    </div>
  );
}
