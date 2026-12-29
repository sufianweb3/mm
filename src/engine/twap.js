import { floorQty, roundPrice, roundTo, clamp } from './utils.js';

export const TWAP_DEFAULTS = Object.freeze({
  side: 'sell',
  totalQty: 500,
  totalQuote: 500,
  durationMs: 60000,
  maxVolumePct: 25,
  limitPrice: null,
  dailyCap: 25000,
  pauseOnDropPct: 3,
  label: '',
});

const DAY_MS = 24 * 60 * 60 * 1000;
const QTY_EPS = 0.01;

const dayOf = (t) => Math.floor(t / DAY_MS) + 1;
const capFromParticipation = (otherQty, pct) => {
  if (!(pct > 0)) return Infinity; // 0 = no participation cap
  const p = clamp(pct, 0, 95) / 100;
  // own / (own + other) <= p  <=>  own <= other * p / (1 - p)
  return (otherQty * p) / (1 - p);
};

/** Validate a TWAP order ticket and return a normalized specification. */
export function normalizeTwapRequest(input = {}) {
  const side = input.side === 'buy' ? 'buy' : input.side === 'sell' ? 'sell' : null;
  if (!side) throw new Error('TWAP side must be "buy" or "sell"');
  const num = (v, fallback) => {
    if (v === undefined || v === null || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  };
  const totalQty = num(input.totalQty, side === 'sell' ? 500 : null);
  const totalQuote = num(input.totalQuote, side === 'buy' ? 500 : null);
  if (side === 'sell') {
    if (!(totalQty >= 1)) throw new Error('TWAP sell total quantity must be at least 1 TST');
    if (totalQty > 1e8) throw new Error('TWAP sell total quantity is too large');
  } else {
    if (!(totalQuote >= 1)) throw new Error('TWAP buy total USDT must be at least 1 USDT');
    if (totalQuote > 1e9) throw new Error('TWAP buy total USDT is too large');
  }
  const durationMs = Math.round(num(input.durationMs, 60000));
  if (!(durationMs >= 2000) || durationMs > DAY_MS) throw new Error('TWAP duration must be between 2s and 24h');
  const maxVolumePct = num(input.maxVolumePct, 25);
  if (!(maxVolumePct >= 0 && maxVolumePct <= 95)) throw new Error('Max % of volume must be between 0 and 95');
  const limitRaw = num(input.limitPrice, null);
  if (limitRaw !== null && !(limitRaw > 0)) throw new Error('Limit price must be a positive number');
  const limitPrice = limitRaw === null ? null : roundPrice(limitRaw);
  const dailyCap = num(input.dailyCap, 25000);
  if (!(dailyCap >= 0)) throw new Error('Daily cap must be zero (unlimited) or positive');
  const pauseOnDropPct = num(input.pauseOnDropPct, 3);
  if (!(pauseOnDropPct >= 0 && pauseOnDropPct <= 90)) throw new Error('Pause-on-drop must be between 0 and 90%');
  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 48) : '';
  return {
    side,
    totalQty: side === 'sell' ? floorQty(totalQty) : null,
    totalQuote: side === 'buy' ? roundTo(totalQuote, 2) : null,
    durationMs,
    maxVolumePct: roundTo(maxVolumePct, 1),
    limitPrice,
    dailyCap: roundTo(dailyCap, 2),
    pauseOnDropPct: roundTo(pauseOnDropPct, 2),
    label: label || (side === 'sell' ? 'TWAP sell' : 'TWAP buy'),
  };
}

/**
 * TWAP / VWAP execution manager (local simulation).
 *
 * Jobs only post passive child orders (post-only, one live child per job). Children are
 * matched exclusively by simulated external taker flow, so the job can never self-trade.
 * Participation is capped against real external market volume: own fills <= pct/(1-pct)
 * of the volume printed by everyone else while the job is active.
 */
export class TwapManager {
  constructor({ maxJobs = 12 } = {}) {
    this.jobs = [];
    this.seq = 0;
    this.maxJobs = maxJobs;
  }

  get activeJobs() {
    return this.jobs.filter((j) => j.status === 'running' || j.status === 'paused');
  }

  start(input, { t, fair }) {
    if (this.activeJobs.length >= this.maxJobs) {
      throw new Error(`At most ${this.maxJobs} TWAP jobs can be active at once`);
    }
    const spec = normalizeTwapRequest(input);
    const job = {
      id: ++this.seq,
      label: spec.label,
      side: spec.side,
      totalQty: spec.totalQty,
      totalQuote: spec.totalQuote,
      durationMs: spec.durationMs,
      maxVolumePct: spec.maxVolumePct,
      limitPrice: spec.limitPrice,
      dailyCap: spec.dailyCap,
      pauseOnDropPct: spec.pauseOnDropPct,
      createdAt: t,
      startedAt: t,
      pausedAt: null,
      pausedMs: 0,
      completedAt: null,
      arrivalPrice: roundTo(fair, 6),
      status: 'running',
      reason: 'Scheduling first child order',
      filledQty: 0,
      filledQuote: 0,
      fillCount: 0,
      otherVolumeQty: 0,
      otherVolumeQuote: 0,
      dailyDay: dayOf(t),
      dailyUsedQuote: 0,
      lastChildAt: -Infinity,
      plan: { qty: 0, price: null, reason: 'Scheduling first child order', capQty: Infinity, allowance: 0, at: t },
    };
    this.jobs.push(job);
    return job;
  }

  cancel(id, t) {
    const job = this.jobs.find((j) => j.id === Number(id));
    if (!job) throw new Error(`Unknown TWAP job: ${id}`);
    if (job.status === 'completed' || job.status === 'cancelled') {
      throw new Error(`TWAP job ${job.id} is already ${job.status}`);
    }
    job.status = 'cancelled';
    job.reason = 'Cancelled by operator';
    job.completedAt = t;
    job.pausedAt = null;
    return job;
  }

  _hasLiveChild(job) {
    return !!(job.plan && job.plan.liveQty > QTY_EPS && job.plan.childPrice !== null);
  }

  /**
   * Update job participation volume. Only prints where the simulated external taker was
   * the maker-side counterparty's flow count as "market volume": own MM prints (base,
   * cleanup, TWAP) are never counted as other-market volume, so the participation cap
   * can only be satisfied by genuine external flow.
   */
  recordMarketTrade({ qty, notional, own = false }) {
    if (own) return;
    for (const job of this.jobs) {
      if (job.status !== 'running' && job.status !== 'paused') continue;
      job.otherVolumeQty += qty;
      job.otherVolumeQuote += notional;
    }
  }

  /** Apply a fill to the job that owns the child order. */
  onFill({ jobId, side, price, qty, t }) {
    const job = this.jobs.find((j) => j.id === Number(jobId));
    if (!job) return null;
    if (job.status === 'cancelled' || job.status === 'completed') return job;
    const notional = price * qty;
    job.filledQty += qty;
    job.filledQuote += notional;
    job.fillCount++;
    const day = dayOf(t);
    if (job.dailyDay !== day) {
      job.dailyDay = day;
      job.dailyUsedQuote = 0;
    }
    job.dailyUsedQuote += notional;
    if (this._isDone(job)) {
      job.status = 'completed';
      job.completedAt = t;
      job.pausedAt = null;
      job.reason = job.side === 'sell'
        ? `Completed: sold ${roundTo(job.filledQty, 2)} TST`
        : `Completed: bought ${roundTo(job.filledQuote, 2)} USDT`;
      job.plan.qty = 0;
      job.plan.reason = 'Completed';
    }
    return job;
  }

  _isDone(job) {
    if (job.side === 'sell') return job.totalQty - job.filledQty <= QTY_EPS / 2;
    return job.totalQuote - job.filledQuote <= 0.01;
  }

  dailyUsed(job, t) {
    const day = dayOf(t);
    if (job.dailyDay !== day) {
      job.dailyDay = day;
      job.dailyUsedQuote = 0;
    }
    return job.dailyUsedQuote;
  }

  activeElapsed(job, t) {
    const pauseExtra = job.pausedAt !== null ? Math.max(0, t - job.pausedAt) : 0;
    return clamp(t - job.startedAt - job.pausedMs - pauseExtra, 0, job.durationMs);
  }

  /**
   * Advance guard state and expiry for all active jobs.
   * ctx: { t, fair, riskState }
   */
  tick({ t, fair, riskState = 'ACTIVE' }) {
    for (const job of this.jobs) {
      if (job.status !== 'running' && job.status !== 'paused') continue;
      if (this._isDone(job)) {
        job.status = 'completed';
        job.completedAt = t;
        job.pausedAt = null;
        continue;
      }
      let pauseReason = null;
      if (riskState !== 'ACTIVE') {
        pauseReason = `Paused by risk state ${riskState}`;
      } else if (job.side === 'sell' && job.pauseOnDropPct > 0
        && fair <= job.arrivalPrice * (1 - job.pauseOnDropPct / 100) + 1e-12) {
        const dropPct = ((job.arrivalPrice - fair) / job.arrivalPrice) * 100;
        pauseReason = `Paused: price dropped ${dropPct.toFixed(2)}% from arrival (limit ${job.pauseOnDropPct}%)`;
      } else {
        const used = this.dailyUsed(job, t);
        if (job.dailyCap > 0 && used >= job.dailyCap - 0.01) {
          pauseReason = `Daily cap reached (${roundTo(used, 2)} / ${roundTo(job.dailyCap, 2)} USDT)`;
        }
      }

      if (pauseReason) {
        if (job.pausedAt === null) job.pausedAt = t;
        job.status = 'paused';
        job.reason = pauseReason;
      } else if (job.pausedAt !== null) {
        job.pausedMs += Math.max(0, t - job.pausedAt);
        job.pausedAt = null;
        job.status = 'running';
        job.reason = 'Resumed';
      }

      const elapsed = this.activeElapsed(job, t);
      if (elapsed >= job.durationMs - 1e-6 && !this._isDone(job)) {
        job.status = 'expired';
        job.reason = `Duration elapsed with ${job.side === 'sell'
          ? `${roundTo(job.totalQty - job.filledQty, 2)} TST`
          : `${roundTo(job.totalQuote - job.filledQuote, 2)} USDT`} unfilled`;
        job.completedAt = t;
        job.pausedAt = null;
        job.plan.qty = 0;
      }
    }
  }

  /**
   * Plan the desired passive child for one running job.
   * ctx: { t, fair, book, config, availableBase, availableQuote, maxOrderNotional, priceTick }
   * Returns a desired order or null. Updates job.plan for diagnostics.
   */
  planChild(job, ctx) {
    const { t, fair, book, config, availableBase, availableQuote, maxOrderNotional, priceTick } = ctx;
    const live = ctx.liveChild || null;
    const liveQty = live ? live.remaining : 0;
    const refreshMs = clamp(job.durationMs / 24, 600, 2500);

    const capQty = capFromParticipation(job.otherVolumeQty, job.maxVolumePct);
    const capAvailable = capQty === Infinity ? Infinity : Math.max(0, capQty - job.filledQty);
    const remainingQuote = job.side === 'buy' ? Math.max(0, job.totalQuote - job.filledQuote) : null;

    const { price, reason: priceReason } = this._childPrice(job, { fair, book, priceTick });
    const orderSide = job.side === 'buy' ? 'bid' : 'ask';
    const remainingBase = job.side === 'sell'
      ? Math.max(0, job.totalQty - job.filledQty)
      : (price > 0 ? Math.max(0, remainingQuote / price) : 0);
    const feeMult = 1 + config.feeBps / 10000;
    const maxAffordable = job.side === 'sell'
      ? Math.max(0, availableBase)
      : (price > 0 ? Math.max(0, availableQuote / (price * feeMult)) : 0);
    const maxOrderBase = price > 0
      ? floorQty(maxOrderNotional / (price * (job.side === 'buy' ? feeMult : 1)))
      : 0;
    const hardCap = Math.min(remainingBase, capAvailable, maxAffordable, maxOrderBase);

    // Keep an existing live child untouched while it is still valid and refresh is not due.
    const refreshDue = t - job.lastChildAt >= refreshMs;
    const liveValid = !!live && liveQty > QTY_EPS && !refreshDue
      && liveQty <= remainingBase + 1e-9
      && (capQty === Infinity || job.filledQty + liveQty <= capQty + QTY_EPS);
    if (liveValid) {
      job.plan = {
        qty: liveQty, price: live.price, reason: priceReason || 'Working passive child', capQty,
        allowance: capAvailable, at: t, liveQty, childPrice: live.price,
      };
      return { side: orderSide, price: live.price, qty: liveQty, tag: 'twap', level: null, jobId: job.id };
    }

    let reason = priceReason;
    let qty = 0;
    if (price > 0 && hardCap > QTY_EPS) {
      const elapsed = this.activeElapsed(job, t);
      const remainingMs = Math.max(0, job.durationMs - elapsed);
      const sliceMs = Math.max(refreshMs, 1000);
      const paceQty = remainingBase * Math.min(1, sliceMs / Math.max(remainingMs, sliceMs));
      qty = floorQty(Math.min(hardCap, Math.max(paceQty, QTY_EPS)));
    }
    if (qty <= QTY_EPS) {
      qty = 0;
      if (!reason) {
        if (remainingBase <= QTY_EPS) reason = 'Nothing left to execute';
        else if (capQty !== Infinity && capAvailable <= QTY_EPS) {
          reason = `Awaiting external volume for ${job.maxVolumePct}% participation cap`;
        } else if (maxAffordable <= QTY_EPS) reason = 'Insufficient free balance for the next child';
        else if (maxOrderBase <= QTY_EPS) reason = 'Max order notional is below one lot';
        else reason = 'Child size below venue lot step';
      }
    } else if (!reason) {
      reason = `Next child: ${qty.toFixed(2)} TST (${job.maxVolumePct}% participation cap)`;
    }
    job.plan = {
      qty, price: qty > 0 ? price : null, reason, capQty, allowance: capAvailable, at: t,
      liveQty, childPrice: price,
    };
    if (qty > 0) job.lastChildAt = t;
    return qty > 0 ? { side: orderSide, price, qty, tag: 'twap', level: null, jobId: job.id } : null;
  }

  _childPrice(job, { fair, book, priceTick }) {
    const extBid = book.best('bid', 'external');
    const extAsk = book.best('ask', 'external');
    const tick = priceTick > 0 ? priceTick : 0.0001;
    if (job.side === 'buy') {
      // Improve the best bid by one tick below the best ask (passive, post-only), never above max price.
      let price = extAsk !== null ? extAsk - tick : extBid !== null ? extBid : fair - tick;
      if (job.limitPrice !== null && price > job.limitPrice + 1e-12) price = job.limitPrice;
      price = roundPrice(price);
      if (extAsk !== null && price >= extAsk - 1e-12) price = roundPrice(extAsk - tick);
      if (!(price > 0)) price = Math.max(tick, roundPrice((extAsk ?? fair) - tick));
      const limited = job.limitPrice !== null && price > job.limitPrice + 1e-12;
      return { price, reason: limited ? `Max price ${job.limitPrice} caps the child` : '' };
    }
    // Sell: improve the best ask by one tick above the best bid, never below min price.
    let price = extBid !== null ? extBid + tick : extAsk !== null ? extAsk : fair + tick;
    if (job.limitPrice !== null && price < job.limitPrice - 1e-12) price = job.limitPrice;
    price = roundPrice(price);
    if (extAsk !== null && price >= extAsk - 1e-12) price = roundPrice(Math.max(extAsk, tick));
    if (!(price > 0)) price = Math.max(tick, roundPrice((extBid ?? fair) + tick));
    const limited = job.limitPrice !== null && price < job.limitPrice - 1e-12;
    return { price, reason: limited ? `Min price ${job.limitPrice} caps the child` : '' };
  }

  snapshot(t) {
    return this.jobs.slice(-24).reverse().map((job) => this.view(job, t));
  }

  view(job, t) {
    const elapsedMs = job.status === 'completed' || job.status === 'cancelled' || job.status === 'expired'
      ? clamp((job.completedAt ?? t) - job.startedAt - job.pausedMs - (job.pausedAt !== null ? (job.completedAt ?? t) - job.pausedAt : 0), 0, job.durationMs)
      : this.activeElapsed(job, t);
    const targetQty = job.side === 'sell' ? job.totalQty : job.totalQuote;
    const done = job.side === 'sell' ? job.filledQty : job.filledQuote;
    const avgFill = job.filledQty > 1e-9 ? job.filledQuote / job.filledQty : null;
    const vwap = job.otherVolumeQty > 1e-9 ? job.otherVolumeQuote / job.otherVolumeQty : null;
    const slipBps = (fill, bench) => {
      if (fill === null || bench === null || !(bench > 0)) return null;
      const raw = ((fill - bench) / bench) * 10000;
      return job.side === 'sell' ? raw : -raw; // positive = favourable for the client
    };
    const capQty = capFromParticipation(job.otherVolumeQty, job.maxVolumePct);
    const totalMarketQty = job.otherVolumeQty + job.filledQty;
    return {
      id: job.id,
      label: job.label,
      side: job.side,
      status: job.status,
      reason: job.reason || job.plan?.reason || '',
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      arrivalPrice: job.arrivalPrice,
      totalQty: job.totalQty,
      totalQuote: job.totalQuote,
      durationMs: job.durationMs,
      elapsedMs: roundTo(elapsedMs, 0),
      remainingMs: roundTo(Math.max(0, job.durationMs - elapsedMs), 0),
      progressPct: targetQty > 0 ? roundTo(clamp((done / targetQty) * 100, 0, 100), 2) : 0,
      filledQty: roundTo(job.filledQty, 4),
      filledQuote: roundTo(job.filledQuote, 2),
      fillCount: job.fillCount,
      avgFillPrice: avgFill === null ? null : roundTo(avgFill, 6),
      maxVolumePct: job.maxVolumePct,
      limitPrice: job.limitPrice,
      dailyCap: job.dailyCap,
      dailyUsedQuote: roundTo(this.dailyUsed(job, t), 2),
      day: dayOf(t),
      pauseOnDropPct: job.pauseOnDropPct,
      otherVolumeQty: roundTo(job.otherVolumeQty, 4),
      marketVwap: vwap === null ? null : roundTo(vwap, 6),
      participationPct: totalMarketQty > 1e-9 ? roundTo((job.filledQty / totalMarketQty) * 100, 2) : 0,
      capQty: capQty === Infinity ? null : roundTo(capQty, 4),
      child: job.plan?.qty > 0 ? { price: job.plan.price, qty: roundTo(job.plan.qty, 2) } : null,
      childReason: job.plan?.reason || '',
      slippage: {
        arrivalBps: slipBps(avgFill, job.arrivalPrice),
        vwapBps: slipBps(avgFill, vwap),
        avgFillPrice: avgFill === null ? null : roundTo(avgFill, 6),
        marketVwap: vwap === null ? null : roundTo(vwap, 6),
      },
    };
  }
}
