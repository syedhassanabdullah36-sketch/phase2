/**
 * Deterministic fixed-point quantity arithmetic using QUANTITY_SCALE = 1000.
 * Example: 1.250 units is represented as 1250n.
 */

import { QUANTITY_DECIMALS, QUANTITY_SCALE_BIGINT } from './constants.ts';

declare const scaledQuantityBrand: unique symbol;

/** Branded bigint representing a quantity scaled by QUANTITY_SCALE (1000). */
export type ScaledQuantity = bigint & { readonly [scaledQuantityBrand]: true };

const DECIMAL_QTY_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

export function asScaledQuantity(value: bigint): ScaledQuantity {
  return value as ScaledQuantity;
}

/**
 * Strictly parse a decimal unit string (max 3 decimal places) into ScaledQuantity.
 */
export function parseScaledQuantity(input: string): ScaledQuantity {
  const trimmed = input.trim();
  const match = DECIMAL_QTY_PATTERN.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid quantity decimal string: "${input}"`);
  }

  const [, sign, wholePart, fracPart = ''] = match;
  if (fracPart.length > QUANTITY_DECIMALS) {
    throw new RangeError(
      `Quantity "${input}" exceeds ${QUANTITY_DECIMALS} decimal places (QUANTITY_SCALE = 1000).`,
    );
  }

  const paddedFrac = fracPart.padEnd(QUANTITY_DECIMALS, '0');
  const magnitude = BigInt(wholePart) * QUANTITY_SCALE_BIGINT + BigInt(paddedFrac);
  return asScaledQuantity(sign === '-' && magnitude !== 0n ? -magnitude : magnitude);
}

/** Construct a ScaledQuantity from an already-scaled integer value. */
export function scaledQuantityFromInteger(value: bigint | number | string): ScaledQuantity {
  if (typeof value === 'bigint') {
    return asScaledQuantity(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`Expected safe integer scaled quantity, received: ${value}`);
    }
    return asScaledQuantity(BigInt(value));
  }
  const trimmed = value.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new RangeError(`Expected integer scaled quantity string, received: "${value}"`);
  }
  return asScaledQuantity(BigInt(trimmed));
}

export function addQuantity(a: ScaledQuantity, b: ScaledQuantity): ScaledQuantity {
  return asScaledQuantity(a + b);
}

export function subtractQuantity(a: ScaledQuantity, b: ScaledQuantity): ScaledQuantity {
  return asScaledQuantity(a - b);
}

/** Convert ScaledQuantity to canonical fixed-3-decimal string (e.g. "2.500"). */
export function scaledQuantityToString(quantity: ScaledQuantity): string {
  const isNegative = quantity < 0n;
  const abs = isNegative ? -quantity : quantity;
  const whole = abs / QUANTITY_SCALE_BIGINT;
  const frac = (abs % QUANTITY_SCALE_BIGINT).toString().padStart(QUANTITY_DECIMALS, '0');
  return `${isNegative ? '-' : ''}${whole}.${frac}`;
}

export function serializeScaledQuantity(quantity: ScaledQuantity): string {
  return quantity.toString();
}
