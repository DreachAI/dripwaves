export interface InvoiceLine {
  readonly sku: string;
  readonly quantity: number;
  readonly unitCents: number;
  readonly discountCents: number;
  readonly taxBasisPoints: number;
}

export interface PricedLine {
  readonly sku: string;
  readonly quantity: number;
  readonly grossCents: number;
  readonly discountCents: number;
  readonly netCents: number;
  readonly taxCents: number;
}

const MAX_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

export function toCents(amount: bigint): number {
  if (amount < 0n || amount > MAX_CENTS) {
    throw new RangeError("cents outside invoice range");
  }
  return Number(amount);
}

export function nonnegativeInteger(value: number, field: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a nonnegative safe integer`);
  }
  return BigInt(value);
}

export function priceLine(line: InvoiceLine): PricedLine {
  if (!line.sku.trim()) {
    throw new RangeError("missing line SKU");
  }
  const quantity = nonnegativeInteger(line.quantity, "quantity");
  if (quantity === 0n) {
    throw new RangeError("quantity must be positive");
  }
  const gross = quantity * nonnegativeInteger(line.unitCents, "unit price");
  const discount = nonnegativeInteger(line.discountCents, "line discount");
  const rate = nonnegativeInteger(line.taxBasisPoints, "tax rate");
  if (discount > gross || rate > 10_000n) {
    throw new RangeError("discount exceeds gross or tax exceeds 100 percent");
  }
  const net = gross - discount;
  const tax = (net * rate + 5_000n) / 10_000n;
  return {
    sku: line.sku,
    quantity: line.quantity,
    grossCents: toCents(gross),
    discountCents: toCents(discount),
    netCents: toCents(net),
    taxCents: toCents(tax),
  };
}
