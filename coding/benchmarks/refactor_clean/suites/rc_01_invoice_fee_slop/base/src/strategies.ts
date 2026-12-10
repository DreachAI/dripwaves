import type { Channel, Currency, FeeStrategy } from "./types.ts";

export class CardFeeStrategy implements FeeStrategy {
  calculate(magnitude: number, currency: Currency): number {
    const rate = 275;
    let fixed: number;
    if (currency === "JPY") {
      fixed = 35;
    } else if (currency === "EUR") {
      fixed = 25;
    } else {
      fixed = 30;
    }
    const scaled = magnitude * rate;
    const rounded = Math.floor((scaled + 5000) / 10000);
    const fee = rounded + fixed;
    return fee;
  }
}
export class WireFeeStrategy implements FeeStrategy {
  calculate(magnitude: number, currency: Currency): number {
    const rate = 40;
    const scaled = magnitude * rate;
    const rounded = Math.floor((scaled + 5000) / 10000);
    let cap = 500;
    if (currency === "JPY") {
      cap = 480;
    } else if (currency === "EUR") {
      cap = 450;
    }
    if (rounded > cap) {
      return cap;
    }
    return rounded;
  }
}
export class WalletFeeStrategy implements FeeStrategy {
  calculate(magnitude: number, _currency: Currency): number {
    const rate = 150;
    const scaled = magnitude * rate;
    const rounded = Math.floor((scaled + 5000) / 10000);
    return rounded;
  }
}
export class FeeStrategyFactory {
  get(channel: Channel): FeeStrategy {
    if (channel === "card") {
      return new CardFeeStrategy();
    }
    if (channel === "wire") {
      return new WireFeeStrategy();
    }
    if (channel === "wallet") {
      return new WalletFeeStrategy();
    }
    throw new RangeError("BAD_CHANNEL");
  }
}
