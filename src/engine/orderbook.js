import { PAIR } from './config.js';
import { bpsDiff } from './utils.js';

/**
 * Small deterministic price-time-priority limit order book.
 * All resting liquidity (external background makers + our MM) lives here.
 * Aggressive flow arrives only through matchMarket(), so the MM can never self-trade.
 */
export class OrderBook {
  constructor({ tickSize = PAIR.tickSize, priceDecimals = PAIR.priceDecimals } = {}) {
    this.tickSize = tickSize;
    this.priceDecimals = priceDecimals;
    this.orders = new Map();
    this.seq = 0;
  }

  priceToTick(price) {
    return Math.round(price / this.tickSize);
  }

  tickToPrice(tick) {
    return Number((tick * this.tickSize).toFixed(this.priceDecimals));
  }

  add({ owner, side, price, qty, t = 0, tag = '', level = null, jobId = null }) {
    if (!(qty > 0) || !(price > 0)) return null;
    const tick = this.priceToTick(price);
    if (tick <= 0) return null;
    const order = {
      id: ++this.seq,
      owner,
      side,
      tick,
      price: this.tickToPrice(tick),
      qty,
      remaining: qty,
      t,
      tag,
      level,
      jobId,
    };
    this.orders.set(order.id, order);
    return order;
  }

  get(id) {
    return this.orders.get(id) || null;
  }

  cancel(id) {
    return this.orders.delete(id);
  }

  cancelWhere(predicate) {
    let n = 0;
    for (const [id, order] of this.orders) {
      if (predicate(order)) {
        this.orders.delete(id);
        n++;
      }
    }
    return n;
  }

  cancelOwner(owner) {
    return this.cancelWhere((o) => o.owner === owner);
  }

  ordersByOwner(owner) {
    const out = [];
    for (const order of this.orders.values()) if (order.owner === owner) out.push(order);
    return out;
  }

  countOwner(owner) {
    let n = 0;
    for (const order of this.orders.values()) if (order.owner === owner) n++;
    return n;
  }

  /** Aggregate resting liquidity by price level. */
  levels(side, { limit = Infinity, owner = null } = {}) {
    const byTick = new Map();
    for (const order of this.orders.values()) {
      if (order.side !== side) continue;
      if (owner && order.owner !== owner) continue;
      let lvl = byTick.get(order.tick);
      if (!lvl) {
        lvl = {
          tick: order.tick, price: order.price, qty: 0, external: 0, mm: 0,
          base: 0, cleanup: 0, twap: 0, orders: 0,
        };
        byTick.set(order.tick, lvl);
      }
      const remaining = order.remaining;
      lvl.qty += remaining;
      lvl.orders++;
      if (order.owner === 'external') {
        lvl.external += remaining;
      } else if (order.owner === 'mm') {
        lvl.mm += remaining;
        if (order.tag === 'cleanup') lvl.cleanup += remaining;
        else if (order.tag === 'twap') lvl.twap += remaining;
        else lvl.base += remaining;
      }
    }
    const out = [...byTick.values()].sort((a, b) => (side === 'bid' ? b.tick - a.tick : a.tick - b.tick));
    return Number.isFinite(limit) ? out.slice(0, limit) : out;
  }

  best(side, owner = null) {
    const top = this.levels(side, { limit: 1, owner })[0];
    return top ? top.price : null;
  }

  /** Total external liquidity within +/- toleranceBps of a price. */
  externalQtyNear(side, price, toleranceBps) {
    let qty = 0;
    for (const order of this.orders.values()) {
      if (order.owner !== 'external' || order.side !== side) continue;
      if (Math.abs(bpsDiff(order.price, price)) <= toleranceBps + 1e-9) qty += order.remaining;
    }
    return qty;
  }

  /**
   * Execute an aggressive market order against resting orders.
   * Calls onFill({ maker, takerSide, price, qty, t }) for every maker fill.
   */
  matchMarket(takerSide, qty, t, onFill) {
    const makerSide = takerSide === 'buy' ? 'ask' : 'bid';
    const makers = [];
    for (const order of this.orders.values()) {
      if (order.side === makerSide) makers.push(order);
    }
    makers.sort((a, b) => {
      const priceCmp = makerSide === 'ask' ? a.tick - b.tick : b.tick - a.tick;
      return priceCmp !== 0 ? priceCmp : a.id - b.id;
    });

    let remaining = qty;
    let notional = 0;
    let filled = 0;
    const fills = [];
    for (const maker of makers) {
      if (remaining <= 1e-9) break;
      const take = Math.min(remaining, maker.remaining);
      if (take <= 1e-9) continue;
      maker.remaining -= take;
      remaining -= take;
      filled += take;
      notional += take * maker.price;
      const fill = {
        makerId: maker.id,
        makerOwner: maker.owner,
        makerTag: maker.tag,
        makerLevel: maker.level,
        makerJobId: maker.jobId ?? null,
        makerSide: maker.side,
        takerSide,
        price: maker.price,
        qty: take,
        t,
      };
      fills.push(fill);
      if (onFill) onFill(fill);
      if (maker.remaining <= 1e-9) this.orders.delete(maker.id);
    }
    return {
      requested: qty,
      filled,
      remaining,
      notional,
      vwap: filled > 0 ? notional / filled : null,
      fills,
    };
  }

  clear() {
    this.orders.clear();
  }
}
