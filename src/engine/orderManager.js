import { roundTo } from './utils.js';

const QUOTE_TAGS = ['base', 'cleanup'];
const keyOf = (d) => `${d.side}:${d.tick}:${roundTo(d.qty, 2).toFixed(2)}:${d.tag}:${d.jobId ?? ''}`;

function emptyStats() {
  return {
    placed: 0,
    cancelled: 0,
    kept: 0,
    rejectedPostOnly: 0,
    rejectedMaxOrders: 0,
    rejectedPreTrade: 0,
    rejectedMaxOrderNotional: 0,
    rejectedMaxTotalNotional: 0,
    rejectedRateLimit: 0,
    maxOpenOrders: 0,
    baseOrders: 0,
    cleanupOrders: 0,
    twapOrders: 0,
    rejects: {},
  };
}

/**
 * Desired-vs-live order reconciliation. Only handles the tags it is asked to manage,
 * cancels/replaces only orders that changed, and enforces pre-trade limits before placing:
 * post-only guard, max open orders, max order notional, max total notional, rolling notional
 * per minute and a caller-supplied pre-trade validator (price band, reference distance, ...).
 */
export class OrderManager {
  constructor(book, { onOrderEvent = null } = {}) {
    this.book = book;
    this.onOrderEvent = onOrderEvent || null;
    this.stats = emptyStats();
    this.minutePlacements = [];
  }

  resetStats() {
    this.stats = emptyStats();
    this.minutePlacements = [];
  }

  _reject(field, code) {
    this.stats[field]++;
    if (code) this.stats.rejects[code] = (this.stats.rejects[code] || 0) + 1;
  }

  _emit(event) {
    if (!this.onOrderEvent) return;
    try { this.onOrderEvent(event); } catch { /* audit listeners must never break trading */ }
  }

  _refreshCounts() {
    const mm = this.book.ordersByOwner('mm');
    this.stats.baseOrders = mm.filter((o) => o.tag === 'base').length;
    this.stats.cleanupOrders = mm.filter((o) => o.tag === 'cleanup').length;
    this.stats.twapOrders = mm.filter((o) => o.tag === 'twap').length;
    this.stats.maxOpenOrders = Math.max(this.stats.maxOpenOrders, mm.length);
  }

  /** Cancel every resting MM order (all tags). */
  cancelAll(reason = 'cancel-all') {
    const mm = this.book.ordersByOwner('mm');
    for (const order of mm) {
      this.book.cancel(order.id);
      this._emit({
        type: 'cancel', reason, id: order.id, side: order.side, price: order.price,
        qty: roundTo(order.remaining, 4), tag: order.tag, jobId: order.jobId ?? null,
      });
    }
    const n = mm.length;
    this.stats.cancelled += n;
    this._refreshCounts();
    return n;
  }

  /** Cancel resting MM orders carrying one of the given tags. */
  cancelTags(tags, reason = 'cancel-tag') {
    const set = new Set(tags);
    const orders = this.book.ordersByOwner('mm').filter((o) => set.has(o.tag));
    for (const order of orders) {
      this.book.cancel(order.id);
      this._emit({
        type: 'cancel', reason, id: order.id, side: order.side, price: order.price,
        qty: roundTo(order.remaining, 4), tag: order.tag, jobId: order.jobId ?? null,
      });
    }
    this.stats.cancelled += orders.length;
    this._refreshCounts();
    return orders.length;
  }

  /**
   * Reconcile live MM orders against a desired order list.
   * desired: [{ side, price, qty, tag, level, jobId? }]
   * Options:
   *   tags      order tags managed by this call (default: base + cleanup)
   *   guard     { limits: { maxOrderNotional, maxTotalNotional, maxNotionalPerMinute }, preTrade(d) }
   */
  sync(desired, { t = 0, maxOpenOrders = 48, tags = QUOTE_TAGS, guard = null } = {}) {
    const tagSet = new Set(tags);
    const allOwn = this.book.ordersByOwner('mm');
    const actual = allOwn.filter((o) => tagSet.has(o.tag));
    const unmanaged = allOwn.length - actual.length;
    const desiredCounts = new Map();
    const desiredKeys = [];
    for (const d of desired) {
      const tick = this.book.priceToTick(d.price);
      const key = keyOf({ side: d.side, tick, qty: d.qty, tag: d.tag, jobId: d.jobId ?? null });
      desiredKeys.push({ d, key });
      desiredCounts.set(key, (desiredCounts.get(key) || 0) + 1);
    }

    let kept = 0;
    const keptCounts = new Map();
    // Cancel orders in the managed tags that aren't in the desired multiset.
    for (const order of actual) {
      const key = keyOf({
        side: order.side, tick: order.tick, qty: order.remaining, tag: order.tag, jobId: order.jobId ?? null,
      });
      const want = desiredCounts.get(key) || 0;
      const already = keptCounts.get(key) || 0;
      if (already < want) {
        keptCounts.set(key, already + 1);
        kept++;
      } else {
        this.book.cancel(order.id);
        this.stats.cancelled++;
        this._emit({
          type: 'cancel', reason: 'reconcile', id: order.id, side: order.side, price: order.price,
          qty: roundTo(order.remaining, 4), tag: order.tag, jobId: order.jobId ?? null,
        });
      }
    }

    // Rolling 60s placement notional (simulation time).
    const windowStart = t - 60000;
    while (this.minutePlacements.length > 0 && this.minutePlacements[0].t < windowStart) {
      this.minutePlacements.shift();
    }
    let rollingNotional = this.minutePlacements.reduce((sum, p) => sum + p.notional, 0);
    const limits = guard?.limits || {};
    const maxOrderNotional = limits.maxOrderNotional ?? Infinity;
    const maxTotalNotional = limits.maxTotalNotional ?? Infinity;
    const maxNotionalPerMinute = limits.maxNotionalPerMinute ?? Infinity;
    const preTrade = guard?.preTrade || null;

    const remainingOwn = this.book.ordersByOwner('mm');
    let openNotional = remainingOwn.reduce((sum, o) => sum + o.remaining * o.price, 0);

    // Place only the missing desired orders (matched existing ones are consumed first).
    const matched = new Map();
    let placed = 0;
    let rejectedPostOnly = 0;
    let rejectedMaxOrders = 0;
    let openCount = kept + unmanaged;
    const extAsk = this.book.best('ask', 'external');
    const extBid = this.book.best('bid', 'external');
    for (const { d, key } of desiredKeys) {
      const used = matched.get(key) || 0;
      if (used < (keptCounts.get(key) || 0)) {
        matched.set(key, used + 1);
        continue;
      }
      if (openCount >= maxOpenOrders) {
        rejectedMaxOrders++;
        this._reject('rejectedMaxOrders');
        continue;
      }
      // Post-only guard against external liquidity only (own stale orders are reconciled too).
      if (d.side === 'bid' && extAsk !== null && d.price >= extAsk) {
        rejectedPostOnly++;
        this._reject('rejectedPostOnly');
        continue;
      }
      if (d.side === 'ask' && extBid !== null && d.price <= extBid) {
        rejectedPostOnly++;
        this._reject('rejectedPostOnly');
        continue;
      }
      const notional = d.price * d.qty;
      if (notional > maxOrderNotional + 1e-9) {
        this._reject('rejectedMaxOrderNotional', 'maxOrderNotional');
        continue;
      }
      if (openNotional + notional > maxTotalNotional + 1e-9) {
        this._reject('rejectedMaxTotalNotional', 'maxTotalNotional');
        continue;
      }
      if (rollingNotional + notional > maxNotionalPerMinute + 1e-9) {
        this._reject('rejectedRateLimit', 'maxNotionalPerMinute');
        continue;
      }
      if (preTrade) {
        const code = preTrade(d);
        if (code) {
          this._reject('rejectedPreTrade', code);
          continue;
        }
      }
      const order = this.book.add({
        owner: 'mm', side: d.side, price: d.price, qty: d.qty, t: d.t ?? t,
        tag: d.tag, level: d.level ?? null, jobId: d.jobId ?? null,
      });
      if (!order) continue;
      placed++;
      openCount++;
      openNotional += notional;
      rollingNotional += notional;
      this.minutePlacements.push({ t, notional });
      this.stats.placed++;
      this._emit({
        type: 'place', reason: d.tag, id: order.id, side: order.side, price: order.price,
        qty: roundTo(order.remaining, 4), tag: order.tag, jobId: order.jobId ?? null,
      });
    }
    this._refreshCounts();
    return { placed, cancelled: actual.length - kept, kept, rejectedPostOnly, rejectedMaxOrders, open: openCount };
  }
}
