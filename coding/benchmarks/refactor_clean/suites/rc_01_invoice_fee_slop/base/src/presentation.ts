import type { Currency, Quote } from "./types.ts";

function formatFee(fee: number, currency: Currency): string {
  const negative = fee < 0 ? "-" : "";
  const amount = Math.abs(fee);
  if (currency === "JPY") {
    return `${negative}¥${amount}`;
  }
  const major = Math.floor(amount / 100);
  const remainder = amount % 100;
  const minor = String(remainder).padStart(2, "0");
  if (currency === "EUR") {
    return `${negative}€${major}.${minor}`;
  }
  return `${negative}$${major}.${minor}`;
}
function formatTotal(total: number, currency: Currency): string {
  const magnitude = Math.abs(total);
  let sign = "";
  if (total < 0) {
    sign = "-";
  }
  if (currency === "JPY") {
    return sign + "¥" + String(magnitude);
  }
  const integerPart = Math.floor(magnitude / 100);
  const fractionalPart = magnitude % 100;
  const digits = String(fractionalPart).padStart(2, "0");
  if (currency === "EUR") {
    return sign + "€" + integerPart + "." + digits;
  }
  return sign + "$" + integerPart + "." + digits;
}
export function presentQuote(fee: number, total: number, currency: Currency): Quote {
  const formattedFee = formatFee(fee, currency);
  const formattedTotal = formatTotal(total, currency);
  return {
    fee: fee,
    total: total,
    feeDisplay: formattedFee,
    totalDisplay: formattedTotal,
  };
}
