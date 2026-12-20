/**
 * Deterministic BigInt monetary arithmetic in paisa (1 major unit = 100 paisa).
 * Zero floating-point arithmetic is performed in calculations.
 */

import { MONEY_DECIMALS, PAISA_PER_UNIT_BIGINT, QUANTITY_SCALE_BIGINT } from './constants.ts';

declare const paisaBrand: unique symbol;

/** Branded bigint representing an exact integer amount in paisa. */
export type PaisaAmount = bigint & { readonly [paisaBrand]: true };

export enum RoundingMode {
  HalfUp = 'HALF_UP',
  Floor = 'FLOOR',
  Trunc = 'TRUNC',
}

const DECIMAL_MONEY_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/** Wrap a trusted integer bigint as a PaisaAmount. */
export function asPaisa(value: bigint): PaisaAmount {
  return value as PaisaAmount;
}

/**
 * Strictly parse a bigint, safe integer (already in paisa), or exact decimal
 * string (major currency units, max 2 decimal places) into PaisaAmount.
 * Rejects floating-point numbers to prevent binary precision loss.
 */
export function parsePaisaFromMajor(input: string): PaisaAmount {
  const trimmed = input.trim();
  const match = DECIMAL_MONEY_PATTERN.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid monetary decimal string: "${input}"`);
  }

  const [, sign, wholePart, fracPart = ''] = match;
  if (fracPart.length > MONEY_DECIMALS) {
    throw new RangeError(
      `Monetary value "${input}" exceeds ${MONEY_DECIMALS} decimal places (paisa precision).`,
    );
  }

  const paddedFrac = fracPart.padEnd(MONEY_DECIMALS, '0');
  const magnitude = BigInt(wholePart) * PAISA_PER_UNIT_BIGINT + BigInt(paddedFrac);
  return asPaisa(sign === '-' && magnitude !== 0n ? -magnitude : magnitude);
}

/** Strictly construct a PaisaAmount from an already-scaled integer paisa value. */
export function paisaFromInteger(value: bigint | number | string): PaisaAmount {
  if (typeof value === 'bigint') {
    return asPaisa(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`Expected safe integer paisa value, received: ${value}`);
    }
    return asPaisa(BigInt(value));
  }
  const trimmed = value.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new RangeError(`Expected integer paisa string, received: "${value}"`);
  }
  return asPaisa(BigInt(trimmed));
}

export function addPaisa(a: PaisaAmount, b: PaisaAmount): PaisaAmount {
  return asPaisa(a + b);
}

export function subtractPaisa(a: PaisaAmount, b: PaisaAmount): PaisaAmount {
  return asPaisa(a - b);
}

export function sumPaisa(values: readonly PaisaAmount[]): PaisaAmount {
  let total = 0n;
  for (const v of values) {
    total += v;
  }
  return asPaisa(total);
}

function divideWithRounding(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  if (denominator <= 0n) {
    throw new RangeError('Denominator must be strictly positive.');
  }

  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n) {
    return quotient;
  }

  if (mode === RoundingMode.Trunc) {
    return quotient;
  }

  if (mode === RoundingMode.Floor) {
    return numerator < 0n ? quotient - 1n : quotient;
  }

  // HALF_UP (rounds ties away from zero for deterministic ledger symmetry)
  const absRemainder = remainder < 0n ? -remainder : remainder;
  if (absRemainder * 2n >= denominator) {
    return numerator < 0n ? quotient - 1n : quotient + 1n;
  }
  return quotient;
}

/**
 * Multiply a unit price in paisa by a scaled quantity (QUANTITY_SCALE = 1000)
 * using deterministic integer division with explicit rounding mode.
 */
export function multiplyPaisaByScaledQuantity(
  unitPricePaisa: PaisaAmount,
  scaledQuantity: bigint,
  mode: RoundingMode = RoundingMode.HalfUp,
): PaisaAmount {
  const product = unitPricePaisa * scaledQuantity;
  return asPaisa(divideWithRounding(product, QUANTITY_SCALE_BIGINT, mode));
}

/**
 * Deterministically allocate a paisa total across positive integer weights
 * using the largest-remainder method so sum(result) === total exactly.
 */
export function allocatePaisaByWeights(
  total: PaisaAmount,
  weights: readonly bigint[],
): PaisaAmount[] {
  if (weights.length === 0) {
    throw new RangeError('Allocation requires at least one weight.');
  }

  let totalWeight = 0n;
  for (const w of weights) {
    if (w < 0n) {
      throw new RangeError('Allocation weights cannot be negative.');
    }
    totalWeight += w;
  }
  if (totalWeight === 0n) {
    throw new RangeError('Sum of allocation weights must be greater than zero.');
  }

  const isNegative = total < 0n;
  const absTotal = isNegative ? -total : total;

  const shares: bigint[] = [];
  const remainders: { index: number; remainder: bigint }[] = [];
  let allocated = 0n;

  for (let i = 0; i < weights.length; i++) {
    const numerator = absTotal * weights[i];
    const base = numerator / totalWeight;
    const remainder = numerator % totalWeight;
    shares.push(base);
    remainders.push({ index: i, remainder });
    allocated += base;
  }

  let leftover = absTotal - allocated;
  remainders.sort((a, b) => {
    if (b.remainder !== a.remainder) {
      return b.remainder > a.remainder ? 1 : -1;
    }
    // Stable tie-breaker by ascending index guarantees deterministic output.
    return a.index - b.index;
  });

  for (let i = 0; leftover > 0n && i < remainders.length; i++) {
    shares[remainders[i].index] += 1n;
    leftover -= 1n;
  }

  return shares.map((share) => asPaisa(isNegative && share !== 0n ? -share : share));
}

/** Convert PaisaAmount to canonical fixed-2-decimal string (e.g. "1234.50"). */
export function paisaToDecimalString(amount: PaisaAmount): string {
  const isNegative = amount < 0n;
  const abs = isNegative ? -amount : amount;
  const whole = abs / PAISA_PER_UNIT_BIGINT;
  const frac = (abs % PAISA_PER_UNIT_BIGINT).toString().padStart(MONEY_DECIMALS, '0');
  return `${isNegative ? '-' : ''}${whole}.${frac}`;
}

/** Serialize PaisaAmount safely for JSON transport (bigint is not JSON-native). */
export function serializePaisa(amount: PaisaAmount): string {
  return amount.toString();
}
