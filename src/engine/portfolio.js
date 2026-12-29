const EPS = 1e-9;

/**
 * Spot inventory, average-cost ledger and PnL attribution for one bot.
 * Total PnL = realized PnL + unrealized PnL (fees included once, on the buy side via cost basis).
 */
export class Portfolio {
  constructor({ base, quote, price, feeBps }) {
    this.initialBase = base;
    this.initialQuote = quote;
    this.initialPrice = price;
    this.initialEquity = quote + base * price;
    this.feeBps = feeBps;

    this.base = base;
    this.quote = quote;
    this.avgCost = price;
    this.costBasis = base * price;

    this.realizedPnl = 0;
    this.feesPaid = 0;
    this.edgeVsFair = 0;
    this.volumeQuote = 0;
    this.buyQty = 0;
    this.sellQty = 0;
    this.fillCount = 0;
    this.cleanupFillCount = 0;
    this.baseFillCount = 0;
    this.twapFillCount = 0;
    this.twapBuyQty = 0;
    this.twapSellQty = 0;
    this.twapBuyQuote = 0;
    this.twapSellQuote = 0;
  }

  /** Apply an MM fill. side is the MM's side. */
  applyFill({ side, price, qty, fair, tag = 'base' }) {
    const notional = price * qty;
    const fee = notional * (this.feeBps / 10000);
    let realizedDelta = 0;
    let edge = 0;

    if (side === 'buy') {
      edge = (fair - price) * qty;
      this.base += qty;
      this.quote -= notional + fee;
      this.costBasis += notional + fee;
      this.avgCost = this.base > EPS ? this.costBasis / this.base : 0;
      this.buyQty += qty;
    } else {
      edge = (price - fair) * qty;
      const avg = this.avgCost;
      realizedDelta = (price - avg) * qty - fee;
      this.realizedPnl += realizedDelta;
      this.base -= qty;
      this.quote += notional - fee;
      this.costBasis -= avg * qty;
      if (this.base <= EPS) {
        this.base = 0;
        this.costBasis = 0;
      } else {
        this.avgCost = this.costBasis / this.base;
      }
      this.sellQty += qty;
    }

    this.feesPaid += fee;
    this.edgeVsFair += edge;
    this.volumeQuote += notional;
    this.fillCount++;
    if (tag === 'cleanup') this.cleanupFillCount++;
    else if (tag === 'twap') {
      this.twapFillCount++;
      if (side === 'buy') {
        this.twapBuyQty += qty;
        this.twapBuyQuote += notional;
      } else {
        this.twapSellQty += qty;
        this.twapSellQuote += notional;
      }
    } else this.baseFillCount++;

    return { fee, realizedDelta, edge };
  }

  /** Mark the portfolio at a reference price. */
  mark(fair) {
    const baseValue = this.base * fair;
    const equity = this.quote + baseValue;
    const unrealizedPnl = (fair - this.avgCost) * this.base;
    const totalPnl = this.realizedPnl + unrealizedPnl;
    return {
      base: this.base,
      quote: this.quote,
      baseValue,
      equity,
      initialEquity: this.initialEquity,
      totalPnl,
      totalPnlPct: this.initialEquity > 0 ? (totalPnl / this.initialEquity) * 100 : 0,
      realizedPnl: this.realizedPnl,
      unrealizedPnl,
      feesPaid: this.feesPaid,
      edgeVsFair: this.edgeVsFair,
      avgCost: this.avgCost,
      inventoryRatioPct: equity > EPS ? (baseValue / equity) * 100 : 0,
      volumeQuote: this.volumeQuote,
      buyQty: this.buyQty,
      sellQty: this.sellQty,
      fillCount: this.fillCount,
      cleanupFillCount: this.cleanupFillCount,
      baseFillCount: this.baseFillCount,
      twapFillCount: this.twapFillCount,
      twapBuyQty: this.twapBuyQty,
      twapSellQty: this.twapSellQty,
      twapBuyQuote: this.twapBuyQuote,
      twapSellQuote: this.twapSellQuote,
    };
  }
}
