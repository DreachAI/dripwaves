export type Currency = "USD" | "EUR" | "JPY";
export type Channel = "card" | "wire" | "wallet";
export type Invoice = {
  currency: Currency;
  channel: Channel;
  subtotal: number;
  preferred?: boolean;
};
export type Quote = {
  fee: number;
  total: number;
  feeDisplay: string;
  totalDisplay: string;
};

const currencyRules = {
  USD: { symbol: "$", decimals: 2, cardFixed: 30, wireCap: 500 },
  EUR: { symbol: "€", decimals: 2, cardFixed: 25, wireCap: 450 },
  JPY: { symbol: "¥", decimals: 0, cardFixed: 35, wireCap: 480 },
} as const;
type CurrencyRules = (typeof currencyRules)[Currency];
const channelRules = {
  card: { basisPoints: 275, fixed: (rules: CurrencyRules) => rules.cardFixed },
  wire: { basisPoints: 40, cap: (rules: CurrencyRules) => rules.wireCap },
  wallet: { basisPoints: 150 },
} satisfies Record<Channel, {
  basisPoints: number;
  fixed?: (rules: CurrencyRules) => number;
  cap?: (rules: CurrencyRules) => number;
}>;
const BASIS = 10_000;
const MAX_SUBTOTAL = 10_000_000_000;

function display(amount: number, { symbol, decimals }: CurrencyRules): string {
  const prefix = (amount < 0 ? "-" : "") + symbol;
  const magnitude = Math.abs(amount);
  if (decimals === 0) return prefix + magnitude;
  const scale = 10 ** decimals;
  const major = Math.floor(magnitude / scale);
  const minor = String(magnitude % scale).padStart(decimals, "0");
  return `${prefix}${major}.${minor}`;
}

export function quoteInvoice({ currency, channel, subtotal, preferred }: Invoice): Quote {
  const magnitude = Math.abs(subtotal);
  if (!Number.isSafeInteger(subtotal) || magnitude > MAX_SUBTOTAL) {
    throw new RangeError("BAD_SUBTOTAL");
  }
  if (typeof currency !== "string" || !Object.hasOwn(currencyRules, currency)) throw new RangeError("BAD_CURRENCY");
  if (typeof channel !== "string" || !Object.hasOwn(channelRules, channel)) throw new RangeError("BAD_CHANNEL");
  const money = currencyRules[currency];
  const rule = channelRules[channel];
  let fee = 0;
  if (magnitude !== 0) {
    fee = Math.floor((magnitude * rule.basisPoints + BASIS / 2) / BASIS);
    if ("fixed" in rule) fee += rule.fixed(money);
    if ("cap" in rule) fee = Math.min(fee, rule.cap(money));
    if (preferred === true) fee = Math.floor(fee / 2);
    if (subtotal < 0 && fee !== 0) fee = -fee;
  }
  const total = subtotal + fee;
  return {
    fee,
    total,
    feeDisplay: display(fee, money),
    totalDisplay: display(total, money),
  };
}
