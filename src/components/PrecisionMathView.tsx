import { useMemo, useState } from 'react';
import {
  allocatePaisaByWeights,
  multiplyPaisaByScaledQuantity,
  paisaToDecimalString,
  parsePaisaFromMajor,
  parseScaledQuantity,
  QUANTITY_SCALE,
  RoundingMode,
  scaledQuantityToString,
  sumPaisa,
} from '../shared/index.ts';

export function PrecisionMathView() {
  const [unitPriceInput, setUnitPriceInput] = useState('125.75');
  const [quantityInput, setQuantityInput] = useState('3.333');
  const [roundingMode, setRoundingMode] = useState<RoundingMode>(RoundingMode.HalfUp);
  const [weightsInput, setWeightsInput] = useState('1, 1, 1');

  const calculation = useMemo(() => {
    try {
      const unitPaisa = parsePaisaFromMajor(unitPriceInput);
      const scaledQty = parseScaledQuantity(quantityInput);
      const rawNumerator = unitPaisa * scaledQty;
      const lineTotal = multiplyPaisaByScaledQuantity(unitPaisa, scaledQty, roundingMode);

      const parsedWeights = weightsInput
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
        .map((part) => {
          if (!/^\d+$/.test(part)) {
            throw new RangeError(`Weights must be non-negative integers (found "${part}").`);
          }
          return BigInt(part);
        });

      const allocations = allocatePaisaByWeights(lineTotal, parsedWeights);
      const allocationSum = sumPaisa(allocations);

      return {
        ok: true as const,
        unitPaisa,
        scaledQty,
        rawNumerator,
        lineTotal,
        parsedWeights,
        allocations,
        allocationSum,
      };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : 'Invalid numeric input.',
      };
    }
  }, [unitPriceInput, quantityInput, roundingMode, weightsInput]);

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Deterministic precision verifier
        </h1>
        <p className="text-sm text-slate-600 max-w-2xl">
          Executes the shared <span className="font-mono text-xs text-slate-800">src/shared/money.ts</span>{' '}
          and <span className="font-mono text-xs text-slate-800">src/shared/quantity.ts</span>{' '}
          BigInt helpers directly with zero floating-point arithmetic.
        </p>
      </header>

      <div className="border border-slate-200 bg-white rounded-lg p-6 space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">
              Unit price (major currency, max 2 decimals)
            </span>
            <input
              type="text"
              value={unitPriceInput}
              onChange={(e) => setUnitPriceInput(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              placeholder="125.75"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">
              Quantity (max 3 decimals, scale {QUANTITY_SCALE})
            </span>
            <input
              type="text"
              value={quantityInput}
              onChange={(e) => setQuantityInput(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              placeholder="3.333"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">
              Allocation weights (comma-separated integers)
            </span>
            <input
              type="text"
              value={weightsInput}
              onChange={(e) => setWeightsInput(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              placeholder="1, 1, 1"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <span className="text-xs font-medium text-slate-700">Rounding mode</span>
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            {(
              [
                { value: RoundingMode.HalfUp, label: 'Half Up' },
                { value: RoundingMode.Floor, label: 'Floor' },
                { value: RoundingMode.Trunc, label: 'Truncate' },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setRoundingMode(option.value)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  roundingMode === option.value
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {!calculation.ok ? (
        <div className="border border-red-200 bg-red-50/60 rounded-lg p-4 text-sm text-red-800">
          {calculation.error}
        </div>
      ) : (
        <div className="space-y-6">
          <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Step</th>
                  <th className="py-2.5 px-4">Representation</th>
                  <th className="py-2.5 px-4 text-right">Exact Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                <tr>
                  <td className="py-3 px-4 font-medium text-slate-900">Parsed unit price</td>
                  <td className="py-3 px-4 text-xs text-slate-500">PaisaAmount (bigint)</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                    {calculation.unitPaisa.toString()}n paisa
                  </td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-slate-900">Parsed quantity</td>
                  <td className="py-3 px-4 text-xs text-slate-500">
                    ScaledQuantity (scale {QUANTITY_SCALE})
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                    {calculation.scaledQty.toString()}n ({scaledQuantityToString(calculation.scaledQty)})
                  </td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-slate-900">Intermediate numerator</td>
                  <td className="py-3 px-4 text-xs text-slate-500">unitPaisa × scaledQty</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                    {calculation.rawNumerator.toString()}n
                  </td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-medium text-slate-900">
                    Rounded line total ({roundingMode})
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-500">Exact paisa / formatted major</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                    {calculation.lineTotal.toString()}n ({paisaToDecimalString(calculation.lineTotal)})
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                Largest-remainder deterministic allocation
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-600">
                Sum invariant:{' '}
                {calculation.allocationSum === calculation.lineTotal ? 'exact match' : 'mismatch'} (
                {calculation.allocationSum.toString()}n = {calculation.lineTotal.toString()}n)
              </span>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Bucket</th>
                  <th className="py-2.5 px-4 text-right">Weight</th>
                  <th className="py-2.5 px-4 text-right">Paisa (bigint)</th>
                  <th className="py-2.5 px-4 text-right">Formatted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {calculation.allocations.map((share, index) => (
                  <tr key={index}>
                    <td className="py-2.5 px-4 text-slate-700">Share {index + 1}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                      {calculation.parsedWeights[index].toString()}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                      {share.toString()}n
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                      {paisaToDecimalString(share)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
