import { clamp, secs } from './utils.js';

/** Signed return in bps of `fair` versus the price about `windowMs` ago. */
export function windowReturnBps(history, now, windowMs, fair) {
  if (!history || history.length === 0) return 0;
  const cutoff = now - windowMs;
  let base = history[0].price;
  for (const point of history) {
    if (point.t <= cutoff + 1e-6) base = point.price;
    else break;
  }
  return ((fair - base) / base) * 10000;
}

/**
 * Risk engine — sits outside the strategy and cannot be overridden by it.
 * Guards: kill/pause latches, data-feed guard, reference-feed guard, price band
 * (halt / widen / one-sided), volatility circuit breaker, drawdown latch, inventory blocks.
 */
export const KILL_SCOPES = Object.freeze(['bot', 'token', 'tenant', 'global']);

export class RiskEngine {
  constructor(config) {
    this.config = config;
    this.anchorPrice = config.initialPrice;
    this.userPaused = false;
    this.killLocks = { bot: false, token: false, tenant: false, global: false };
    this.locked = false;
    this.breakerUntil = -1;
    this.breakerTrippedAt = -1;
    this.breakerTrips = 0;
    this.wasBreakerActive = false;
    this.wasBandOutside = false;
    this.prevBlockBids = false;
    this.prevBlockAsks = false;
    this.prevDataHalt = false;
    this.prevRefHalt = false;
    this.prevState = 'ACTIVE';
    this.dayStartEquity = null;
    this.peakEquity = null;
    this.drawdownLatched = false;
    this.status = null;
  }

  setConfig(config) {
    this.config = config;
  }

  _syncLock() {
    this.locked = KILL_SCOPES.some((scope) => this.killLocks[scope]);
    return this.locked;
  }

  activeKillScopes() {
    return KILL_SCOPES.filter((scope) => this.killLocks[scope]);
  }

  /** Engage the kill switch at one of the four scopes: bot, token, tenant or global. */
  kill(scope = 'bot') {
    const key = KILL_SCOPES.includes(scope) ? scope : 'bot';
    this.killLocks[key] = true;
    this._syncLock();
    this.userPaused = false;
    return key;
  }

  pause(paused) {
    if (this.locked) return;
    this.userPaused = !!paused;
  }

  /**
   * Clear kill/pause/drawdown latches. `scope` defaults to the bot scope; pass
   * "all" (or no scope) to clear every kill-switch latch. Drawdown is re-based on the next mark.
   */
  rearm(scope = 'all') {
    if (scope === 'all') {
      for (const key of KILL_SCOPES) this.killLocks[key] = false;
    } else if (KILL_SCOPES.includes(scope)) {
      this.killLocks[scope] = false;
    } else {
      for (const key of KILL_SCOPES) this.killLocks[key] = false;
    }
    this._syncLock();
    if (!this.locked) {
      this.userPaused = false;
      this.drawdownLatched = false;
      this.peakEquity = null;
      this.dayStartEquity = null;
    }
  }

  /** Reset the daily drawdown high-water mark (called on a simulated day roll). */
  rollDay(equity) {
    this.dayStartEquity = Number.isFinite(equity) ? equity : null;
    this.peakEquity = Number.isFinite(equity) ? equity : null;
  }

  reset() {
    this.userPaused = false;
    for (const key of KILL_SCOPES) this.killLocks[key] = false;
    this.locked = false;
    this.breakerUntil = -1;
    this.breakerTrippedAt = -1;
    this.breakerTrips = 0;
    this.wasBreakerActive = false;
    this.wasBandOutside = false;
    this.prevBlockBids = false;
    this.prevBlockAsks = false;
    this.prevDataHalt = false;
    this.prevRefHalt = false;
    this.prevState = 'ACTIVE';
    this.dayStartEquity = null;
    this.peakEquity = null;
    this.drawdownLatched = false;
    this.status = null;
  }

  /**
   * Evaluate all guards for the current tick.
   * feed:      { wsConnected, bookAgeMs, clockSkewMs } | null
   * reference: { price, ageMs, deviationBps } | null
   * Returns { status, messages, stateChanged }.
   */
  update({ t, fair, history, mark, feed = null, reference = null }) {
    const cfg = this.config;
    const messages = [];
    const windowMs = cfg.volatilityWindowMs;
    const threshold = cfg.volatilityThresholdBps;
    const signedReturnBps = windowReturnBps(history, t, windowMs, fair);
    const absReturnBps = Math.abs(signedReturnBps);

    // --- Volatility circuit breaker (cooldown extends while the move persists) ---
    const prevActive = this.wasBreakerActive;
    const continuing = t < this.breakerUntil;
    if (absReturnBps >= threshold) {
      if (!continuing) {
        this.breakerTrips++;
        this.breakerTrippedAt = t;
        const dir = signedReturnBps > 0 ? '+' : '';
        const verb = cfg.breakerAction === 'pause' ? 'pausing quotes' : `widening to ${cfg.breakerWidenMult}x spread`;
        messages.push({
          type: 'risk', level: 'warn',
          text: `Volatility breaker tripped: ${dir}${(signedReturnBps / 100).toFixed(2)}% in ${(windowMs / 1000).toFixed(1)}s → ${verb}`,
        });
      }
      this.breakerUntil = Math.max(this.breakerUntil, t + cfg.breakerCooldownMs);
    }
    const breakerActive = t < this.breakerUntil;
    if (prevActive && !breakerActive) {
      messages.push({
        type: 'risk', level: 'info',
        text: 'Volatility breaker cleared → normal quoting resumes',
      });
    }
    this.wasBreakerActive = breakerActive;

    // --- Hard price band anchored to the session's initial price ---
    const bandAction = cfg.bandAction || 'halt';
    const bandFrac = cfg.priceBandPct / 100;
    const floor = this.anchorPrice * (1 - bandFrac);
    const ceiling = this.anchorPrice * (1 + bandFrac);
    const bandOutside = fair < floor - 1e-12 || fair > ceiling + 1e-12;
    if (bandOutside !== this.wasBandOutside) {
      if (bandOutside) {
        const verb = bandAction === 'halt'
          ? 'cancelling all quotes'
          : bandAction === 'widen'
            ? 'switching to defensive width'
            : 'quoting one side only';
        messages.push({
          type: 'risk', level: 'danger',
          text: `Price band breached: fair ${fair.toFixed(4)} is outside ${floor.toFixed(4)}–${ceiling.toFixed(4)} → ${verb}`,
        });
      } else {
        messages.push({
          type: 'risk', level: 'info',
          text: `Price returned inside band ${floor.toFixed(4)}–${ceiling.toFixed(4)} → quotes may resume`,
        });
      }
      this.wasBandOutside = bandOutside;
    }
    const bandBlockBids = bandOutside && bandAction === 'one_sided' && fair > ceiling + 1e-12;
    const bandBlockAsks = bandOutside && bandAction === 'one_sided' && fair < floor - 1e-12;

    // --- Inventory guard: block the side that would make the imbalance worse ---
    const ratioPct = mark.inventoryRatioPct;
    const target = cfg.inventoryTargetPct;
    const maxDev = cfg.maxInventoryDeviationPct;
    const invBlockBids = ratioPct >= target + maxDev - 1e-9;
    const invBlockAsks = ratioPct <= target - maxDev + 1e-9;
    if (invBlockBids !== this.prevBlockBids) {
      messages.push({
        type: 'risk', level: invBlockBids ? 'warn' : 'info',
        text: invBlockBids
          ? `Inventory guard: bids paused — token weight ${ratioPct.toFixed(1)}% ≥ ${(target + maxDev).toFixed(0)}% cap`
          : 'Inventory guard released: bids may quote again',
      });
    }
    if (invBlockAsks !== this.prevBlockAsks) {
      messages.push({
        type: 'risk', level: invBlockAsks ? 'warn' : 'info',
        text: invBlockAsks
          ? `Inventory guard: asks paused — token weight ${ratioPct.toFixed(1)}% ≤ ${(target - maxDev).toFixed(0)}% floor`
          : 'Inventory guard released: asks may quote again',
      });
    }
    this.prevBlockBids = invBlockBids;
    this.prevBlockAsks = invBlockAsks;

    // --- Data guards: stale book, WS down, clock skew ---
    const dataReasons = [];
    if (feed) {
      if (feed.wsConnected === false) dataReasons.push('WS disconnected');
      if (Number.isFinite(feed.bookAgeMs) && feed.bookAgeMs > cfg.dataStaleMs + 1e-9) {
        dataReasons.push(`book stale ${(feed.bookAgeMs / 1000).toFixed(1)}s > ${(cfg.dataStaleMs / 1000).toFixed(1)}s`);
      }
      if (Number.isFinite(feed.clockSkewMs) && Math.abs(feed.clockSkewMs) > cfg.maxClockSkewMs + 1e-9) {
        dataReasons.push(`clock skew ${Math.round(feed.clockSkewMs)}ms > ${cfg.maxClockSkewMs}ms`);
      }
    }
    const dataHalt = dataReasons.length > 0;
    if (dataHalt !== this.prevDataHalt) {
      messages.push({
        type: 'risk', level: dataHalt ? 'danger' : 'info',
        text: dataHalt
          ? `Data guard: quoting halted — ${dataReasons.join('; ')}`
          : 'Data guard cleared — market data healthy again',
      });
      this.prevDataHalt = dataHalt;
    }

    // --- Reference price guard (only when reference sync is enabled) ---
    const refEnabled = !!cfg.referenceSyncEnabled;
    const refReasons = [];
    let refStale = false;
    let refAgeMs = null;
    let refDeviationBps = null;
    if (reference) {
      refAgeMs = Number.isFinite(reference.ageMs) ? reference.ageMs : null;
      refDeviationBps = Number.isFinite(reference.deviationBps) ? reference.deviationBps : null;
      refStale = refAgeMs !== null && refAgeMs > cfg.referenceStaleMs + 1e-9;
      if (refEnabled) {
        if (refStale) refReasons.push(`reference stale ${(refAgeMs / 1000).toFixed(1)}s > ${(cfg.referenceStaleMs / 1000).toFixed(1)}s`);
        if (refDeviationBps !== null && Math.abs(refDeviationBps) > cfg.referenceMaxDeviationBps + 1e-9) {
          refReasons.push(`deviation ${refDeviationBps >= 0 ? '+' : ''}${refDeviationBps.toFixed(1)} bps > ${cfg.referenceMaxDeviationBps} bps`);
        }
      }
    }
    const refHalt = refEnabled && refReasons.length > 0;
    if (refHalt !== this.prevRefHalt) {
      messages.push({
        type: 'risk', level: refHalt ? 'danger' : 'info',
        text: refHalt
          ? `Reference guard: quoting halted — ${refReasons.join('; ')}`
          : 'Reference guard cleared — reference feed back within limits',
      });
      this.prevRefHalt = refHalt;
    }

    // --- Daily drawdown latch (peak-to-trough equity drawdown until rearm) ---
    let drawdownPct = 0;
    if (mark && Number.isFinite(mark.equity)) {
      const equity = mark.equity;
      if (this.dayStartEquity === null) this.dayStartEquity = equity;
      if (this.peakEquity === null) this.peakEquity = equity;
      this.peakEquity = Math.max(this.peakEquity, equity);
      drawdownPct = this.peakEquity > 0 ? ((this.peakEquity - equity) / this.peakEquity) * 100 : 0;
      if (!this.drawdownLatched && cfg.maxDailyDrawdownPct > 0 && drawdownPct >= cfg.maxDailyDrawdownPct - 1e-9) {
        this.drawdownLatched = true;
        messages.push({
          type: 'risk', level: 'danger',
          text: `Daily drawdown limit hit: -${drawdownPct.toFixed(2)}% from peak equity (limit ${cfg.maxDailyDrawdownPct}%) → quoting halted until rearm`,
        });
      }
    }
    const drawdownHalt = this.drawdownLatched;

    // --- Effective blocks shown to the strategy ---
    const blockBids = invBlockBids || bandBlockBids;
    const blockAsks = invBlockAsks || bandBlockAsks;
    const bandHalt = bandOutside && bandAction === 'halt';
    const bandWiden = bandOutside && bandAction === 'widen';
    const bandOneSided = bandOutside && bandAction === 'one_sided';

    // --- Effective bot state: kill > pause > data/ref/band/drawdown > breaker > normal ---
    let state = 'ACTIVE';
    let reason = blockBids && invBlockBids
      ? 'One-sided quoting: bids paused (inventory overweight)'
      : blockAsks && invBlockAsks
        ? 'One-sided quoting: asks paused (inventory underweight)'
        : 'Two-sided quoting inside guardrails';
    if (bandOneSided) {
      reason = bandBlockBids
        ? 'Price band one-sided: bids blocked above ceiling (asks only)'
        : 'Price band one-sided: asks blocked below floor (bids only)';
    } else if (blockBids && !invBlockBids) {
      reason = 'One-sided quoting: bids blocked by guard';
    } else if (blockAsks && !invBlockAsks) {
      reason = 'One-sided quoting: asks blocked by guard';
    }

    let breakerIsReason = false;
    if (this.locked) {
      state = 'KILLED';
      reason = 'Kill switch engaged — cancel-all latched until rearm';
    } else if (this.userPaused) {
      state = 'PAUSED';
      reason = 'Paused by operator — no new quotes';
    } else if (dataHalt) {
      state = 'HALTED';
      reason = `Data guard: ${dataReasons.join('; ')} — all quotes cancelled`;
    } else if (refHalt) {
      state = 'HALTED';
      reason = `Reference guard: ${refReasons.join('; ')} — all quotes cancelled`;
    } else if (bandHalt) {
      state = 'HALTED';
      reason = `Price band breached — fair outside ${floor.toFixed(4)}–${ceiling.toFixed(4)}`;
    } else if (drawdownHalt) {
      state = 'HALTED';
      reason = `Daily drawdown limit hit (-${drawdownPct.toFixed(2)}% ≥ ${cfg.maxDailyDrawdownPct}%) — rearm to resume`;
    } else if (breakerActive && cfg.breakerAction === 'pause') {
      state = 'HALTED';
      reason = `Volatility breaker: quoting paused (${secs(this.breakerUntil - t)} left)`;
      breakerIsReason = true;
    } else if (bandWiden) {
      state = 'WIDENED';
      reason = `Price band breach: defensive width ×${cfg.breakerWidenMult}, size ×${cfg.breakerSizeMult}, cleanup suspended`;
    } else if (breakerActive) {
      state = 'WIDENED';
      reason = `Volatility breaker: spread ${cfg.breakerWidenMult}x, size ${cfg.breakerSizeMult}x, cleanup suspended`;
    }

    const stateChanged = state !== this.prevState && !this.locked && !this.userPaused;
    if (stateChanged && state === 'HALTED' && breakerIsReason) {
      messages.push({ type: 'risk', level: 'danger', text: 'Risk state: HALTED — volatility breaker pausing all quotes' });
    }
    this.prevState = state;

    const remainingMs = Math.max(0, this.breakerUntil - t);
    const killSwitch = {
      locked: this.locked,
      scopes: { ...this.killLocks },
      active: this.activeKillScopes(),
    };
    if (this.locked && this.activeKillScopes().length > 0) {
      const active = this.activeKillScopes();
      if (active.some((s) => s !== 'bot')) {
        // keep reason explicit for higher scopes; precedence is unchanged
        const scopeText = active.join(' + ');
        if (state === 'KILLED') {
          // eslint-disable-next-line no-unused-expressions
          reason = `Kill switch engaged (${scopeText}) — cancel-all latched until rearm`;
        }
      }
    }
    const status = {
      state,
      reason,
      anchor: this.anchorPrice,
      blockBids,
      blockAsks,
      killSwitch,
      breaker: {
        active: breakerActive,
        until: this.breakerUntil,
        remainingMs,
        windowMs,
        thresholdBps: threshold,
        signedReturnBps,
        absReturnBps,
        action: cfg.breakerAction,
        widenMult: cfg.breakerWidenMult,
        sizeMult: cfg.breakerSizeMult,
        cooldownMs: cfg.breakerCooldownMs,
        trippedAt: this.breakerTrippedAt,
        trips: this.breakerTrips,
      },
      band: {
        floor,
        ceiling,
        bandPct: cfg.priceBandPct,
        action: bandAction,
        outside: bandOutside,
        blockBids: bandBlockBids,
        blockAsks: bandBlockAsks,
        distanceToFloorPct: ((fair - floor) / fair) * 100,
        distanceToCeilingPct: ((ceiling - fair) / fair) * 100,
      },
      inventory: {
        ratioPct,
        targetPct: target,
        maxDeviationPp: maxDev,
        deviationPp: ratioPct - target,
        blockBids: invBlockBids,
        blockAsks: invBlockAsks,
        skewFrac: clamp((ratioPct - target) / maxDev, -1, 1),
      },
      dataGuard: {
        active: dataHalt,
        reasons: dataReasons,
        wsConnected: feed ? feed.wsConnected !== false : true,
        bookAgeMs: feed?.bookAgeMs ?? 0,
        clockSkewMs: feed?.clockSkewMs ?? 0,
        staleMs: cfg.dataStaleMs,
        maxClockSkewMs: cfg.maxClockSkewMs,
      },
      reference: {
        enabled: refEnabled,
        guardActive: refHalt,
        reasons: refReasons,
        stale: refStale,
        ageMs: refAgeMs,
        price: reference?.price ?? null,
        deviationBps: refDeviationBps,
        maxDeviationBps: cfg.referenceMaxDeviationBps,
        staleMs: cfg.referenceStaleMs,
        followSpeedPct: cfg.referenceFollowSpeedPct,
      },
      drawdown: {
        latched: this.drawdownLatched,
        active: drawdownHalt,
        drawdownPct,
        peakEquity: this.peakEquity,
        dayStartEquity: this.dayStartEquity,
        limitPct: cfg.maxDailyDrawdownPct,
      },
    };
    this.status = status;
    return { status, messages, stateChanged };
  }
}
