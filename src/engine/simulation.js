import { DEFAULT_CONFIG, PAIR, TICK_MS, sanitizeConfigPatch } from './config.js';
import { createRng, roundTo, clamp, bpsDiff, secs } from './utils.js';
import { STRESS_SCENARIOS, getScenario, sampleScenario } from '../shared/scenarios.js';
import { OrderBook } from './orderbook.js';
import { Portfolio } from './portfolio.js';
import { RiskEngine, KILL_SCOPES } from './risk.js';
import { OrderManager } from './orderManager.js';
import { buildDesiredOrders, inventorySkew } from './strategy.js';
import { MARKET_MODEL, buildExternalBook, generateTakerFlow, stepNaturalFair } from './market.js';
import { AuditLog } from './audit.js';
import { evaluateExchangeKpi } from './kpi.js';
import { TwapManager } from './twap.js';

const MAX_CANDLES = 180;
const MAX_TRADES = 40;
const MAX_FILLS = 36;
const MAX_EVENTS = 140;
const MAX_EQUITY_POINTS = 180;
const AUTO_FIRST_MS = [6000, 9000];
const AUTO_GAP_MS = [14000, 24000];

const naturalProps = () => ({
  priceBps: 0, liq: 1, flow: 0, flowMult: 1, spreadMult: 1, volMult: 1,
});

const EMPTY_META = Object.freeze({
  quoting: false, reservation: 1, skewFrac: 0, skewBps: 0, halfSpreadBps: 0,
  cleanupEnabled: false, cleanupSuspended: false, cleanupRangeBps: 0, maxCleanupLevels: 0,
  gapsFilled: 0, desiredBase: 0, desiredCleanup: 0,
  priceSource: 'fair', referencePrice: null, referenceDeviationBps: null,
  controlSpreadTighten: 1, controlSizeBoost: 1,
  depthShaper: { enabled: false, active: false, multBid: 1, multAsk: 1 },
  depth: null,
});

/**
 * Authoritative single-pair trading simulation. No I/O, no wall-clock dependency:
 * all time comes from step(dtMs) so tests can drive it deterministically.
 */
export class Simulation {
  constructor({ seed, config, autoStress = false, audit = null, onEvent = null } = {}) {
    this.config = { ...DEFAULT_CONFIG, ...sanitizeConfigPatch(config) };
    this.seed = (seed === undefined || seed === null ? (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) : seed) >>> 0;
    this.tickMs = TICK_MS;
    this.autoStress = !!autoStress;
    this._providedAudit = audit || null;
    this._onEvent = typeof onEvent === 'function' ? onEvent : null;
    this._initSession();
  }

  _initSession() {
    const cfg = this.config;
    this.rng = createRng(this.seed || 0x1a2b3c4d);
    this.refRng = createRng((this.seed ^ 0x9e3779b9) >>> 0);
    this.t = 0;
    this.tick = 0;
    this.anchorPrice = cfg.initialPrice;
    this.fair = cfg.initialPrice;
    this.prevFair = this.fair;
    this.sessionHigh = this.fair;
    this.sessionLow = this.fair;
    this.props = naturalProps();
    this.realFeed = null; // when enabled, fair value follows a real testnet pool price (normalized index)
    this.auditLog = this._providedAudit || new AuditLog();

    this.book = new OrderBook();
    this.portfolio = new Portfolio({
      base: cfg.initialBase, quote: cfg.initialQuote, price: cfg.initialPrice, feeBps: cfg.feeBps,
    });
    this.risk = new RiskEngine(cfg);
    this._pendingOrderEvents = [];
    this.lastOrderAuditT = -Infinity;
    this.orderManager = new OrderManager(this.book, {
      onOrderEvent: (ev) => {
        // Individual order place/cancel events are buffered and written to the audit log as
        // compact batches (at most ~1/sec) so ladder re-quotes cannot flood the append-only log.
        this._pendingOrderEvents.push(ev);
        if (this._pendingOrderEvents.length > 400) this._pendingOrderEvents.splice(0, 200);
      },
    });
    this.twap = new TwapManager();

    // Simulated reference feed (weighted index that follows fair with lag + noise).
    this.reference = {
      price: cfg.initialPrice, lastUpdateT: 0, ageMs: 0, deviationBps: 0, stale: false,
    };
    // Injectable market-data faults for data-guard drills.
    this.feed = {
      wsDown: false, clockSkewMs: 0, staleBook: false, bookFrozenAt: null, staleReference: false,
    };
    this.kpiStatus = null;
    this.volumeBuckets = new Map();
    this.volume24h = { totalQuote: 0, ownQuote: 0, trades: 0 };

    this.priceHistory = [{ t: 0, price: this.fair }];
    this.candles = [];
    this.trades = [];
    this.fills = [];
    this.events = [];
    this.equityCurve = [];
    this.scenario = null;
    this.autoNextAt = this.autoStress ? this.rng.range(AUTO_FIRST_MS[0], AUTO_FIRST_MS[1]) : null;

    this.kpi = { samples: 0, twoSidedSamples: 0, spreadOkSamples: 0 };
    this.totalVolumeQuote = 0;
    this.totalTradeCount = 0;
    this.totalFillCount = 0;
    this.lastOwnDepth = { bid: 0, ask: 0, total: 0 };
    this.lastQuotes = { bid: null, ask: null, spreadBps: null };

    this.botMeta = this._emptyMeta();
    this.lastSyncAt = -Infinity;
    this.lastQuoteFair = null;
    this.fillsSinceSync = 0;
    this.syncNow = true;
    this.forceExternalRebuild = true;
    this.lastExternalBuild = { fair: null, liq: null, t: -Infinity };
    this.prevRiskSignature = '';
    this.riskStatus = null;
    this.lastEventSeq = 0;
    this.lastTradeSeq = 0;
    this.lastFillSeq = 0;

    this._log('system', 'info', `Session initialized · ${PAIR.symbol} · seed ${this.seed} · simulated venue only`);
  }

  _emptyMeta() {
    return {
      ...EMPTY_META,
      reservation: this.fair,
      cleanupEnabled: !!this.config.cleanupEnabled,
      cleanupRangeBps: this.config.cleanupRangeBps,
      halfSpreadBps: this.config.targetSpreadBps / 2,
    };
  }

  _log(type, level, text) {
    const event = { id: ++this.lastEventSeq, t: this.t, type, level, text };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    if (this._onEvent) {
      try { this._onEvent({ kind: 'event', event }); } catch { /* observers must never break the engine */ }
    }
  }

  _audit({ actor = 'operator', action, target = '', before = null, after = null, detail = '' }) {
    if (!String(action).startsWith('order.')) this._flushOrderAudit(true);
    return this.auditLog.add({
      t: this.t, simTime: this.t, actor, action, target, before, after, detail,
    });
  }

  /** Write buffered order place/cancel events to the audit log as one compact batch. */
  _flushOrderAudit(force = false) {
    const pending = this._pendingOrderEvents;
    if (pending.length === 0) return null;
    if (!force && this.t - this.lastOrderAuditT < 1000) return null;
    this._pendingOrderEvents = [];
    this.lastOrderAuditT = this.t;
    const counts = { place: 0, cancel: 0 };
    const byTag = {};
    for (const ev of pending) {
      counts[ev.type] = (counts[ev.type] || 0) + 1;
      const key = `${ev.type}:${ev.tag}${ev.jobId ? `#${ev.jobId}` : ''}`;
      byTag[key] = (byTag[key] || 0) + 1;
    }
    const reasons = [...new Set(pending.filter((e) => e.type === 'cancel').map((e) => e.reason).filter(Boolean))];
    const sample = pending.slice(0, 4).map((ev) => ({
      type: ev.type, side: ev.side, price: ev.price, qty: ev.qty, tag: ev.tag,
      jobId: ev.jobId ?? null, reason: ev.reason ?? '',
    }));
    return this.auditLog.add({
      t: this.t, simTime: this.t, actor: 'order-manager', action: 'order.batch',
      target: Object.keys(byTag).slice(0, 6).join(', ').slice(0, 120),
      detail: { counts, byTag, reasons, buffered: pending.length, sample },
    });
  }

  _referenceInfo() {
    const ref = this.reference;
    return { ...ref };
  }

  _currentFeed() {
    const f = this.feed;
    return {
      wsConnected: !f.wsDown,
      bookAgeMs: f.staleBook && f.bookFrozenAt !== null ? Math.max(0, this.t - f.bookFrozenAt) : 0,
      clockSkewMs: f.clockSkewMs,
    };
  }

  // ---------------------------------------------------------------- Scenarios

  startScenario(name, { intensity = 1 } = {}) {
    const def = getScenario(name);
    if (!def) throw new Error(`Unknown scenario: ${name}`);
    if (this.realFeed?.enabled) {
      throw new Error('Real testnet feed is active — disable testnet sync before running simulated scenarios');
    }
    if (def.id === 'natural') {
      this.cancelScenario();
      return;
    }
    const inten = clamp(Number.isFinite(Number(intensity)) ? Number(intensity) : 1, 0.25, 2);
    this.scenario = {
      id: def.id,
      name: def.name,
      icon: def.icon,
      tone: def.tone,
      description: def.description,
      startAt: this.t,
      durationMs: def.durationMs,
      intensity: inten,
      startFair: this.fair,
      noise: 0,
    };
    this.forceExternalRebuild = true;
    this.syncNow = true;
    if (this.autoStress) {
      this.autoNextAt = this.t + def.durationMs + this.rng.range(AUTO_GAP_MS[0], AUTO_GAP_MS[1]);
    }
    this._log('scenario', 'warn', `Scenario started: ${def.name} · ${Math.round(inten * 100)}% intensity · ${(def.durationMs / 1000).toFixed(0)}s`);
  }

  cancelScenario() {
    if (!this.scenario) {
      this.props = naturalProps();
      return;
    }
    const name = this.scenario.name;
    this.scenario = null;
    this.props = naturalProps();
    this.forceExternalRebuild = true;
    this.syncNow = true;
    if (this.autoStress) this.autoNextAt = this.t + this.rng.range(AUTO_FIRST_MS[0], AUTO_FIRST_MS[1]);
    this._log('scenario', 'info', `Scenario cancelled: ${name} → natural market`);
  }

  setAutoStress(enabled) {
    const next = !!enabled;
    if (next === this.autoStress) return;
    this.autoStress = next;
    if (next) {
      const remaining = this.scenario ? Math.max(0, this.scenario.startAt + this.scenario.durationMs - this.t) : 0;
      this.autoNextAt = this.t + remaining + this.rng.range(AUTO_FIRST_MS[0], AUTO_FIRST_MS[1]);
      this._log('system', 'info', 'Auto stress enabled — random conditions will fire periodically');
    } else {
      this.autoNextAt = null;
      this._log('system', 'info', 'Auto stress disabled');
    }
  }

  /** Enable/update/disable the real testnet pool price feed. Price is normalized to the session index. */
  setRealMarket(feed) {
    const price = feed ? Number(feed.price) : NaN;
    const enable = !!feed && feed.enabled !== false && Number.isFinite(price) && price > 0;
    const was = !!this.realFeed?.enabled;
    if (!enable) {
      if (was) {
        this.realFeed = { enabled: false };
        this._log('system', 'info', 'Real testnet feed disabled — simulated fair value resumes');
        this.forceExternalRebuild = true;
        this.syncNow = true;
      }
      return;
    }
    this.realFeed = {
      enabled: true,
      chain: String(feed.chain || ''),
      source: String(feed.source || 'testnet pool'),
      price: price,
      rawPrice: feed.rawPrice ?? null,
      priceNativePerToken: feed.priceNativePerToken ?? null,
      baselinePriceNative: feed.baselinePriceNative ?? null,
      reserveToken: feed.reserveToken ?? null,
      reserveNative: feed.reserveNative ?? null,
      swaps: feed.swaps ?? null,
      updatedAt: feed.updatedAt || new Date().toISOString(),
    };
    if (!was) {
      this.scenario = null;
      this.autoStress = false;
      this.autoNextAt = null;
      this.props = naturalProps();
      this.forceExternalRebuild = true;
      this.syncNow = true;
      this._log('system', 'info', `Real testnet feed enabled: ${this.realFeed.chain} pool price → index ${price.toFixed(4)}`);
    }
  }

  _maybeAutoStress() {
    if (this.realFeed?.enabled) return;
    if (!this.autoStress || this.scenario || this.autoNextAt === null) return;
    if (this.t < this.autoNextAt) return;
    const def = this.rng.pick(STRESS_SCENARIOS);
    const intensity = this.rng.range(0.75, 1.35);
    this.startScenario(def.id, { intensity });
  }

  _advanceFair(dtMs) {
    const dtSec = dtMs / 1000;

    if (this.realFeed?.enabled && this.realFeed.price > 0) {
      if (this.scenario) {
        this.scenario = null;
        this.forceExternalRebuild = true;
        this.syncNow = true;
      }
      this.fair = roundTo(Math.max(0.01, this.realFeed.price), 6);
      this.props = naturalProps();
      this.sessionHigh = Math.max(this.sessionHigh, this.fair);
      this.sessionLow = Math.min(this.sessionLow, this.fair);
      return;
    }

    if (this.scenario) {
      const sc = this.scenario;
      const def = getScenario(sc.id);
      const elapsed = this.t - sc.startAt;
      const progress = clamp(elapsed / sc.durationMs, 0, 1);
      const mods = sampleScenario(def, progress);

      const sigma = MARKET_MODEL.normalSigmaPerSqrtSec * mods.volMult * 1.35;
      sc.noise = clamp(sc.noise + sigma * Math.sqrt(dtSec) * this.rng.normal(), -0.05, 0.05);

      const target = sc.startFair * (1 + (mods.priceBps * sc.intensity) / 10000);
      this.fair = Math.max(0.01, target * Math.exp(sc.noise));
      this.props = {
        ...mods,
        priceBps: mods.priceBps * sc.intensity,
        phase: 'scenario',
      };

      if (elapsed >= sc.durationMs - 1e-6) {
        const name = sc.name;
        this.scenario = null;
        this.forceExternalRebuild = true;
        this.syncNow = true;
        if (this.autoStress) this.autoNextAt = this.t + this.rng.range(AUTO_GAP_MS[0], AUTO_GAP_MS[1]);
        this._log('scenario', 'info', `Scenario complete: ${name} — natural market resumes at ${this.fair.toFixed(4)}`);
      }
    } else {
      this.fair = stepNaturalFair({ fair: this.fair, anchor: this.anchorPrice, dtSec, rng: this.rng });
      this.props = naturalProps();
    }

    this.fair = roundTo(Math.max(0.01, this.fair), 6);
    this.sessionHigh = Math.max(this.sessionHigh, this.fair);
    this.sessionLow = Math.min(this.sessionLow, this.fair);
  }

  _updateReference() {
    const cfg = this.config;
    const ref = this.reference;
    if (!this.feed.staleReference) {
      if (!(ref.price > 0)) ref.price = this.fair;
      const follow = clamp(cfg.referenceFollowSpeedPct / 100, 0.01, 1);
      const noise = cfg.referenceNoiseBps > 0 ? (cfg.referenceNoiseBps / 10000) * this.refRng.normal() : 0;
      const next = ref.price + (this.fair - ref.price) * follow;
      ref.price = roundTo(Math.max(0.01, next * (1 + noise)), 6);
      ref.lastUpdateT = this.t;
    }
    ref.ageMs = Math.max(0, this.t - ref.lastUpdateT);
    ref.deviationBps = bpsDiff(ref.price, this.fair);
    ref.stale = ref.ageMs > cfg.referenceStaleMs + 1e-9;
  }

  // ---------------------------------------------------------------- Market data / flow

  _refreshExternalBook(force = false) {
    if (this.feed.staleBook) return false;
    const extCount = this.book.countOwner('external');
    const since = this.t - this.lastExternalBuild.t;
    const fairMove = this.lastExternalBuild.fair === null ? Infinity : Math.abs(bpsDiff(this.fair, this.lastExternalBuild.fair));
    const liqMove = this.lastExternalBuild.liq === null ? Infinity : Math.abs(this.props.liq - this.lastExternalBuild.liq);
    const need = force || this.forceExternalRebuild || extCount === 0 || since >= 900 || fairMove >= 3.5 || liqMove >= 0.12;
    if (!need) return false;
    buildExternalBook(this.book, this.rng, { fair: this.fair, t: this.t, props: this.props });
    this.lastExternalBuild = { fair: this.fair, liq: this.props.liq, t: this.t };
    this.forceExternalRebuild = false;
    return true;
  }

  _onMakerFill(fill) {
    const own = fill.makerOwner === 'mm';
    const mmSide = fill.takerSide === 'buy' ? 'sell' : 'buy';
    const jobId = own && fill.makerTag === 'twap' ? (fill.makerJobId ?? null) : null;
    const trade = {
      id: ++this.lastTradeSeq,
      t: fill.t,
      takerSide: fill.takerSide,
      price: fill.price,
      qty: fill.qty,
      notional: fill.price * fill.qty,
      own,
      tag: own ? fill.makerTag : 'external',
      jobId,
      mmSide: own ? mmSide : null,
    };
    this.trades.push(trade);
    this.totalVolumeQuote += trade.notional;
    this.totalTradeCount++;
    this._recordVolume(trade);
    this.twap.recordMarketTrade({ qty: fill.qty, notional: trade.notional, own });
    this._applyTradeToCandle(trade);

    if (!own) return;

    const result = this.portfolio.applyFill({
      side: mmSide, price: fill.price, qty: fill.qty, fair: this.fair, tag: fill.makerTag,
    });
    if (jobId !== null) {
      this.twap.onFill({ jobId, side: mmSide, price: fill.price, qty: fill.qty, t: fill.t });
    }
    const record = {
      id: ++this.lastFillSeq,
      t: fill.t,
      side: mmSide,
      price: fill.price,
      qty: fill.qty,
      notional: fill.price * fill.qty,
      tag: fill.makerTag,
      jobId,
      level: fill.makerLevel,
      edge: result.edge,
      fee: result.fee,
      realizedDelta: result.realizedDelta,
      fair: this.fair,
    };
    this.fills.push(record);
    this.fillsSinceSync++;
    this.totalFillCount++;
    const verb = fill.makerTag === 'cleanup' ? 'Cleanup' : fill.makerTag === 'twap' ? `TWAP #${jobId}` : 'Base';
    this._log(
      'fill', 'info',
      `${verb} ${mmSide} filled · ${fill.qty.toFixed(2)} TST @ ${fill.price.toFixed(4)} · edge ${result.edge >= 0 ? '+' : ''}${result.edge.toFixed(2)} USDT`,
    );
    this._audit({
      actor: 'order-manager',
      action: 'fill',
      target: `${mmSide} ${fill.makerTag}${jobId !== null ? ` #${jobId}` : ''}`,
      detail: {
        price: fill.price, qty: roundTo(fill.qty, 4), notional: roundTo(trade.notional, 2),
        fee: roundTo(result.fee, 4), edge: roundTo(result.edge, 4), jobId,
      },
    });
  }

  _recordVolume(trade) {
    const minute = Math.floor(trade.t / 60000);
    let bucket = this.volumeBuckets.get(minute);
    if (!bucket) {
      bucket = { minute, totalQuote: 0, ownQuote: 0, trades: 0 };
      this.volumeBuckets.set(minute, bucket);
    }
    bucket.totalQuote += trade.notional;
    bucket.trades++;
    if (trade.own) bucket.ownQuote += trade.notional;
    this.volume24h.totalQuote += trade.notional;
    this.volume24h.trades++;
    if (trade.own) this.volume24h.ownQuote += trade.notional;
    // Rolling 24h window (1,440 one-minute buckets).
    const cutoff = minute - 1439;
    for (const [key, old] of this.volumeBuckets) {
      if (key >= cutoff) break;
      this.volume24h.totalQuote -= old.totalQuote;
      this.volume24h.ownQuote -= old.ownQuote;
      this.volume24h.trades -= old.trades;
      this.volumeBuckets.delete(key);
    }
  }

  // ---------------------------------------------------------------- Candles

  _candleBucket(t) {
    return Math.floor(t / this.config.candleIntervalMs) * this.config.candleIntervalMs;
  }

  _ensureCandle(bucket, seedPrice) {
    let c = this.candles[this.candles.length - 1];
    if (!c || c.t !== bucket) {
      c = { t: bucket, o: seedPrice, h: seedPrice, l: seedPrice, c: seedPrice, v: 0, notional: 0 };
      this.candles.push(c);
      if (this.candles.length > MAX_CANDLES) this.candles.splice(0, this.candles.length - MAX_CANDLES);
    }
    return c;
  }

  _applyTradeToCandle(trade) {
    const c = this._ensureCandle(this._candleBucket(trade.t), this.prevFair);
    c.h = Math.max(c.h, trade.price);
    c.l = Math.min(c.l, trade.price);
    c.v += trade.qty;
    c.notional += trade.notional;
  }

  _markCandle() {
    const c = this._ensureCandle(this._candleBucket(this.t), this.prevFair);
    c.h = Math.max(c.h, this.fair);
    c.l = Math.min(c.l, this.fair);
    c.c = this.fair;
  }

  // ---------------------------------------------------------------- Risk + bot

  _updateRiskAndReact() {
    const mark = this.portfolio.mark(this.fair);
    const { status, messages } = this.risk.update({
      t: this.t, fair: this.fair, history: this.priceHistory, mark,
      feed: this._currentFeed(), reference: this._referenceInfo(),
    });
    for (const m of messages) this._log(m.type, m.level, m.text);
    this.riskStatus = status;

    const sig = `${status.state}|${status.blockBids ? 1 : 0}${status.blockAsks ? 1 : 0}`;
    if (sig !== this.prevRiskSignature) {
      this.prevRiskSignature = sig;
      this.syncNow = true;
      if (status.state === 'HALTED' || status.state === 'KILLED' || status.state === 'PAUSED') {
        this.orderManager.cancelAll(`risk-${status.state.toLowerCase()}`);
      }
    }
    return status;
  }

  /** Pre-trade checks run on every order (size, notional, price band, reference distance, tick/lot, self-trade). */
  _preTradeCheck(d) {
    const cfg = this.config;
    if (!(d.qty > 0)) return 'size';
    if (!(d.price > 0)) return 'price';
    const ticks = d.price / PAIR.tickSize;
    if (Math.abs(ticks - Math.round(ticks)) > 1e-4) return 'tickSize';
    const lots = d.qty / PAIR.qtyStep;
    if (Math.abs(lots - Math.round(lots)) > 1e-4) return 'lotSize';
    const notional = d.price * d.qty;
    if (notional < 1 - 1e-9) return 'minNotional';

    // Hard price band for limit prices: never chase above the ceiling or sell below the floor;
    // when fair is outside and the band action is widen/one_sided, the risk-reducing side is
    // allowed to quote outside the band.
    const band = this.riskStatus?.band || {
      floor: this.anchorPrice * (1 - cfg.priceBandPct / 100),
      ceiling: this.anchorPrice * (1 + cfg.priceBandPct / 100),
      outside: false,
    };
    const liveOutside = this.fair > band.ceiling + 1e-12 || this.fair < band.floor - 1e-12;
    if (d.price > band.ceiling + 1e-12) {
      if (d.side === 'bid') return 'priceBand';
      const allowAsk = liveOutside && this.fair > band.ceiling && cfg.bandAction !== 'halt';
      if (!allowAsk) return 'priceBand';
    } else if (d.price < band.floor - 1e-12) {
      if (d.side === 'ask') return 'priceBand';
      const allowBid = liveOutside && this.fair < band.floor && cfg.bandAction !== 'halt';
      if (!allowBid) return 'priceBand';
    }

    if (cfg.referenceSyncEnabled && this.reference && !this.reference.stale && this.reference.price > 0) {
      if (Math.abs(bpsDiff(d.price, this.reference.price)) > cfg.referenceMaxDeviationBps + 1e-9) {
        return 'referenceDistance';
      }
    }

    if (cfg.selfTradePolicy !== 'ALLOW') {
      if (d.side === 'bid') {
        const ownAsk = this.book.best('ask', 'mm');
        if (ownAsk !== null && d.price >= ownAsk - 1e-12) return 'selfTrade';
      } else {
        const ownBid = this.book.best('bid', 'mm');
        if (ownBid !== null && d.price <= ownBid + 1e-12) return 'selfTrade';
      }
    }
    return null;
  }

  _orderGuard() {
    const cfg = this.config;
    return {
      limits: {
        maxOrderNotional: cfg.maxOrderNotional,
        maxTotalNotional: cfg.maxTotalNotional,
        maxNotionalPerMinute: cfg.maxNotionalPerMinute,
      },
      preTrade: (d) => this._preTradeCheck(d),
    };
  }

  /** Balances and order slots already committed to resting TWAP child orders. */
  _reservedForBot() {
    let quote = 0;
    let base = 0;
    let openCount = 0;
    const feeMult = 1 + this.config.feeBps / 10000;
    for (const order of this.book.ordersByOwner('mm')) {
      if (order.tag !== 'twap') continue;
      openCount++;
      if (order.side === 'bid') quote += order.remaining * order.price * feeMult;
      else base += order.remaining;
    }
    return { quote, base, openCount };
  }

  _syncBot() {
    const cfg = this.config;
    const status = this.riskStatus;
    const canQuote = status && (status.state === 'ACTIVE' || status.state === 'WIDENED');
    const control = this.kpiStatus?.controller || null;

    if (!canQuote) {
      if (this.book.countOwner('mm') > 0) this.orderManager.cancelAll('not-quoting');
      const { meta } = buildDesiredOrders({
        config: cfg, fair: this.fair, book: this.book, portfolio: this.portfolio,
        risk: status || { state: 'PAUSED' }, reference: this.reference, control, t: this.t,
      });
      this.botMeta = meta;
      this.lastQuoteFair = null;
      this.lastSyncAt = this.t;
      this.fillsSinceSync = 0;
      this.syncNow = false;
      return false;
    }

    const markPrice = cfg.referenceSyncEnabled && this.reference && !this.reference.stale
      ? this.reference.price : this.fair;
    const refreshDue = this.t - this.lastSyncAt >= cfg.refreshIntervalMs;
    const repriceDue = this.lastQuoteFair === null || Math.abs(bpsDiff(markPrice, this.lastQuoteFair)) >= cfg.repriceThresholdBps;
    // Reference changes and KPI controller changes also force a re-quote.
    const shouldSync = this.syncNow || this.fillsSinceSync > 0 || refreshDue || repriceDue;
    if (!shouldSync) return false;

    const prevMeta = this.botMeta;
    const { orders, meta } = buildDesiredOrders({
      config: cfg, fair: this.fair, book: this.book, portfolio: this.portfolio, risk: status,
      reference: this.reference, control, reserved: this._reservedForBot(), t: this.t,
    });
    this.orderManager.sync(orders, {
      t: this.t, maxOpenOrders: cfg.maxOpenOrders, tags: ['base', 'cleanup'], guard: this._orderGuard(),
    });
    this.botMeta = meta;
    this.lastSyncAt = this.t;
    this.lastQuoteFair = markPrice;
    this.fillsSinceSync = 0;
    this.syncNow = false;

    if (meta.gapsFilled > 0 && ((prevMeta.gapsFilled || 0) === 0 || prevMeta.cleanupSuspended || !prevMeta.quoting)) {
      this._log(
        'cleanup', 'info',
        `Chart cleanup: ${meta.gapsFilled} gap-fill order${meta.gapsFilled === 1 ? '' : 's'} placed in empty book bands within ±${(meta.cleanupRangeBps / 100).toFixed(2)}%`,
      );
    }
    return true;
  }

  /** Reconcile TWAP child orders (post-only, matched only by external flow). */
  _syncTwap() {
    const cfg = this.config;
    const status = this.riskStatus;
    this.twap.tick({ t: this.t, fair: this.fair, riskState: status?.state || 'ACTIVE' });
    const own = this.book.ordersByOwner('mm');
    const twapOwn = own.filter((o) => o.tag === 'twap');
    const feeMult = 1 + cfg.feeBps / 10000;
    const desired = [];
    for (const job of this.twap.jobs) {
      if (job.status !== 'running') continue;
      const liveChild = twapOwn.find((o) => o.jobId === job.id) || null;
      let baseUsed = 0;
      let quoteUsed = 0;
      for (const o of own) {
        if (o.tag === 'twap' && o.jobId === job.id) continue;
        if (o.side === 'ask') baseUsed += o.remaining;
        else quoteUsed += o.remaining * o.price * feeMult;
      }
      const d = this.twap.planChild(job, {
        t: this.t, fair: this.fair, book: this.book, config: cfg,
        availableBase: Math.max(0, this.portfolio.base - baseUsed),
        availableQuote: Math.max(0, this.portfolio.quote - quoteUsed),
        maxOrderNotional: cfg.maxOrderNotional, priceTick: PAIR.tickSize, liveChild,
      });
      if (d) desired.push(d);
    }
    this.orderManager.sync(desired, {
      t: this.t, maxOpenOrders: cfg.maxOpenOrders, tags: ['twap'], guard: this._orderGuard(),
    });
  }

  /** Best resting MM quote excluding TWAP execution children. */
  _bestOwnQuote(side) {
    let best = null;
    for (const order of this.book.orders.values()) {
      if (order.owner !== 'mm' || order.tag === 'twap' || order.side !== side) continue;
      if (best === null || (side === 'bid' ? order.price > best : order.price < best)) best = order.price;
    }
    return best;
  }

  /** Depth in USDT within ±1/±2/±5% of mid: total, own, external and own share. */
  _computeDepthByBand(mid = this.fair) {
    const out = {};
    const pcts = [1, 2, 5];
    for (const p of pcts) {
      out[`p${p}`] = {
        bid: { total: 0, own: 0, external: 0 },
        ask: { total: 0, own: 0, external: 0 },
      };
    }
    for (const order of this.book.orders.values()) {
      const notional = order.remaining * order.price;
      for (const p of pcts) {
        const lo = mid * (1 - p / 100);
        const hi = mid * (1 + p / 100);
        const inBand = order.side === 'bid'
          ? order.price >= lo - 1e-12 && order.price <= mid + 1e-12
          : order.price <= hi + 1e-12 && order.price >= mid - 1e-12;
        if (!inBand) continue;
        const bucket = out[`p${p}`][order.side];
        bucket.total += notional;
        if (order.owner === 'mm') bucket.own += notional;
        else bucket.external += notional;
      }
    }
    for (const p of pcts) {
      const band = out[`p${p}`];
      for (const side of ['bid', 'ask']) {
        const b = band[side];
        b.ownSharePct = b.total > 1e-9 ? (b.own / b.total) * 100 : 0;
      }
      band.total = {
        total: band.bid.total + band.ask.total,
        own: band.bid.own + band.ask.own,
        external: band.bid.external + band.ask.external,
        ownSharePct: 0,
      };
      band.total.ownSharePct = band.total.total > 1e-9 ? (band.total.own / band.total.total) * 100 : 0;
    }
    return out;
  }

  _computeOwnDepth(mid = this.lastMid ?? this.fair) {
    const bands = this._computeDepthByBand(mid);
    return { bid: bands.p2.bid.own, ask: bands.p2.ask.own, total: bands.p2.total.own };
  }

  _sampleKpis() {
    const cfg = this.config;
    const ownBid = this._bestOwnQuote('bid');
    const ownAsk = this._bestOwnQuote('ask');
    const twoSided = ownBid !== null && ownAsk !== null;
    const spreadBps = twoSided ? ((ownAsk - ownBid) / ((ownAsk + ownBid) / 2)) * 10000 : null;
    const slaOk = twoSided && spreadBps <= cfg.spreadSlaBps + 1e-9;
    this.kpi.samples++;
    if (twoSided) this.kpi.twoSidedSamples++;
    if (slaOk) this.kpi.spreadOkSamples++;
    const bid = this.book.best('bid');
    const ask = this.book.best('ask');
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : this.fair;
    this.lastMid = mid;
    const bands = this._computeDepthByBand(mid);
    this.lastDepthBands = bands;
    this.lastQuotes = { bid: ownBid, ask: ownAsk, spreadBps };
    this.lastOwnDepth = { bid: bands.p2.bid.own, ask: bands.p2.ask.own, total: bands.p2.total.own };
    this.kpiStatus = evaluateExchangeKpi({
      quoteSpreadBps: spreadBps,
      ownDepth2Pct: this.lastOwnDepth.total,
      volume24hQuote: this.volume24h.totalQuote,
      elapsedMs: this.t,
    }, cfg);
  }

  _sampleEquity() {
    if (this.t % 500 !== 0) return;
    const mark = this.portfolio.mark(this.fair);
    this.equityCurve.push({
      t: this.t, equity: mark.equity, pnl: mark.totalPnl, fair: this.fair,
    });
    if (this.equityCurve.length > MAX_EQUITY_POINTS) {
      this.equityCurve.splice(0, this.equityCurve.length - MAX_EQUITY_POINTS);
    }
  }

  // ---------------------------------------------------------------- Main tick

  step(dtMs = TICK_MS) {
    const prevFair = this.fair;
    this.prevFair = prevFair;
    this.t += dtMs;
    this.tick++;

    this._maybeAutoStress();
    this._advanceFair(dtMs);
    this._updateReference();

    this.priceHistory.push({ t: this.t, price: this.fair });
    const keepHistoryMs = Math.max(this.config.volatilityWindowMs, 2500) + 1000;
    while (this.priceHistory.length > 2 && this.priceHistory[0].t < this.t - keepHistoryMs) {
      this.priceHistory.shift();
    }

    this._refreshExternalBook(false);
    generateTakerFlow(this.book, this.rng, {
      t: this.t, props: this.props, onMakerFill: (fill) => this._onMakerFill(fill),
    });
    this._markCandle();

    this._updateRiskAndReact();
    this._syncTwap();
    this._syncBot();
    this._sampleKpis();
    this._sampleEquity();

    if (this.trades.length > MAX_TRADES) this.trades.splice(0, this.trades.length - MAX_TRADES);
    if (this.fills.length > MAX_FILLS) this.fills.splice(0, this.fills.length - MAX_FILLS);
    this._flushOrderAudit(false);
    this.prevFair = this.fair;
  }

  // ---------------------------------------------------------------- Operator controls

  _recomputeAfterControl() {
    this._updateRiskAndReact();
    this._syncTwap();
    this._syncBot();
    this._sampleKpis();
  }

  setBotPaused(paused) {
    const next = !!paused;
    if (this.risk.locked) {
      if (!next) return;
      this._log('bot', 'warn', 'Bot is killed — rearm the kill switch before changing pause state');
      return;
    }
    if (this.risk.userPaused === next) return;
    const before = this.risk.userPaused;
    this.risk.pause(next);
    this._audit({ action: next ? 'bot.pause' : 'bot.resume', target: 'bot', before: { paused: before }, after: { paused: next } });
    this._log('bot', next ? 'warn' : 'info', next
      ? 'Operator paused quoting — all MM orders cancelled'
      : 'Operator resumed quoting — strategy will re-quote');
    this.syncNow = true;
    if (next) this.orderManager.cancelAll('operator-pause');
    this._recomputeAfterControl();
  }

  /** Engage the kill switch at one of four scopes: bot, token, tenant or global. */
  killSwitch(scope = 'bot', { actor = 'operator' } = {}) {
    const key = KILL_SCOPES.includes(scope) ? scope : 'bot';
    const before = { ...this.risk.killLocks };
    if (this.risk.killLocks[key]) return key;
    this.risk.kill(key);
    const cancelled = this.orderManager.cancelAll(`kill-${key}`);
    this._log('bot', 'danger', `KILL SWITCH (${key} scope) engaged — cancel-all (${cancelled} orders) latched across the book; rearm required`);
    this._audit({
      actor, action: 'kill-switch', target: key, before, after: { ...this.risk.killLocks },
      detail: { cancelled, scope: key, state: 'KILLED' },
    });
    this.syncNow = true;
    this._recomputeAfterControl();
    return key;
  }

  killBot() {
    return this.killSwitch('bot');
  }

  /** Clear kill latches for one scope or all scopes (default), then resume if allowed. */
  rearmSwitch(scope = 'all', { actor = 'operator' } = {}) {
    const target = scope === 'all' || !KILL_SCOPES.includes(scope) ? 'all' : scope;
    const before = { locks: { ...this.risk.killLocks }, paused: this.risk.userPaused };
    const wasHeld = this.risk.locked || this.risk.userPaused;
    const beforeDrawdown = this.risk.drawdownLatched;
    if (!wasHeld && !(target === 'all' && beforeDrawdown)) return;
    this.risk.rearm(target);
    this._log('bot', 'info', `Bot rearmed (${target}) — guards re-evaluated, quoting resumes automatically if limits allow`);
    this._audit({
      actor, action: 'rearm', target, before,
      after: { locks: { ...this.risk.killLocks }, paused: this.risk.userPaused, drawdownLatched: this.risk.drawdownLatched },
    });
    this.syncNow = true;
    this._recomputeAfterControl();
  }

  rearmBot() {
    return this.rearmSwitch('all');
  }

  /** Inject or clear simulated market-data faults (WS, stale book, stale reference, clock skew). */
  setFeedFault(patch = {}, { actor = 'operator' } = {}) {
    const before = {
      wsDown: this.feed.wsDown, clockSkewMs: this.feed.clockSkewMs, staleBook: this.feed.staleBook,
      staleReference: this.feed.staleReference,
    };
    if ('wsDown' in patch) this.feed.wsDown = !!patch.wsDown;
    if ('staleBook' in patch) {
      const next = !!patch.staleBook;
      if (next && !this.feed.staleBook) this.feed.bookFrozenAt = this.t;
      if (!next) this.feed.bookFrozenAt = null;
      this.feed.staleBook = next;
    }
    if ('staleReference' in patch) this.feed.staleReference = !!patch.staleReference;
    if ('clockSkewMs' in patch) {
      const n = Number(patch.clockSkewMs);
      this.feed.clockSkewMs = Number.isFinite(n) ? clamp(Math.round(n), -60000, 60000) : 0;
    }
    const after = {
      wsDown: this.feed.wsDown, clockSkewMs: this.feed.clockSkewMs, staleBook: this.feed.staleBook,
      staleReference: this.feed.staleReference,
    };
    const changed = Object.keys(after).filter((k) => before[k] !== after[k]);
    if (changed.length === 0) return [];
    this._audit({ actor, action: 'feed-fault', target: 'market-data', before, after });
    const active = [];
    if (after.wsDown) active.push('WS down');
    if (after.staleBook) active.push('stale book');
    if (after.staleReference) active.push('stale reference');
    if (Math.abs(after.clockSkewMs) > 0) active.push(`clock skew ${after.clockSkewMs}ms`);
    this._log('risk', active.length ? 'warn' : 'info', active.length
      ? `Data-fault drill injected: ${active.join(', ')} — data/reference guards will react`
      : 'Data-fault drill cleared — market data healthy');
    this.syncNow = true;
    this._recomputeAfterControl();
    return changed;
  }

  /** Start a simulated TWAP buy/sell job. Children are passive and matched only by external flow. */
  startTwap(input, { actor = 'operator' } = {}) {
    const job = this.twap.start(input, { t: this.t, fair: this.fair });
    this._audit({
      actor, action: 'twap.start', target: `job #${job.id}`, after: {
        side: job.side, totalQty: job.totalQty, totalQuote: job.totalQuote, durationMs: job.durationMs,
        maxVolumePct: job.maxVolumePct, limitPrice: job.limitPrice, dailyCap: job.dailyCap,
        pauseOnDropPct: job.pauseOnDropPct, arrivalPrice: job.arrivalPrice,
      },
    });
    this._log('bot', 'info', `TWAP #${job.id} started: ${job.side === 'sell' ? `sell ${job.totalQty} TST` : `buy ${job.totalQuote} USDT`} over ${(job.durationMs / 1000).toFixed(0)}s · max ${job.maxVolumePct}% of external volume · arrival ${job.arrivalPrice.toFixed(4)}`);
    this.syncNow = true;
    this._recomputeAfterControl();
    return this.twap.view(job, this.t);
  }

  cancelTwap(id, { actor = 'operator' } = {}) {
    const existing = this.twap.jobs.find((j) => j.id === Number(id));
    const before = existing ? this.twap.view(existing, this.t) : null;
    const job = this.twap.cancel(id, this.t);
    this._audit({ actor, action: 'twap.cancel', target: `job #${job.id}`, before: { status: before.status }, after: { status: job.status } });
    this._log('bot', 'warn', `TWAP #${job.id} cancelled by operator (${roundTo(job.filledQty, 2)} TST filled)`);
    this.syncNow = true;
    this._recomputeAfterControl();
    return this.twap.view(job, this.t);
  }

  /** Dead-man's switch: called by the local watchdog when the engine heartbeat is missed. */
  watchdogCancelAll(reason = 'Engine heartbeat missed', { actor = 'watchdog' } = {}) {
    const openBefore = this.book.countOwner('mm');
    const cancelled = this.orderManager.cancelAll('watchdog');
    this._log('risk', 'danger', `${reason} — watchdog executed cancel-all (${cancelled} of ${openBefore} orders cancelled)`);
    this._audit({
      actor, action: 'watchdog.cancel-all', target: 'all-accounts',
      before: { openOrders: openBefore }, after: { openOrders: this.book.countOwner('mm') },
      detail: { cancelled, reason },
    });
    // Once the heartbeat returns (and the engine is allowed to step again) the ladder re-quotes
    // immediately instead of waiting for the next refresh interval.
    this.syncNow = true;
    return cancelled;
  }

  updateConfig(patch, { actor = 'operator' } = {}) {
    const clean = sanitizeConfigPatch(patch, this.config);
    const keys = Object.keys(clean);
    if (keys.length === 0) return [];
    const parts = [];
    const changed = [];
    const before = {};
    const after = {};
    for (const key of keys) {
      const prev = this.config[key];
      if (prev === clean[key]) continue;
      changed.push(key);
      before[key] = prev;
      after[key] = clean[key];
      parts.push(`${key} ${typeof prev === 'number' ? roundTo(prev, 2) : prev}→${typeof clean[key] === 'number' ? roundTo(clean[key], 2) : clean[key]}`);
    }
    if (changed.length === 0) return [];
    this.config = { ...this.config, ...clean };
    this.risk.setConfig(this.config);
    this._log('bot', 'info', `Parameters updated: ${parts.join(', ')}`);
    this._audit({ actor, action: 'config.update', target: 'bot', before, after, detail: { changed } });
    this.syncNow = true;
    this._recomputeAfterControl();
    return changed;
  }

  // ---------------------------------------------------------------- Snapshot

  getSnapshot(runtime = {}) {
    const cfg = this.config;
    const fair = this.fair;
    const mark = this.portfolio.mark(fair);
    const status = this.riskStatus;
    const kpi = this.kpi;
    const meta = this.botMeta;

    const bookBid = this.book.best('bid');
    const bookAsk = this.book.best('ask');
    const extBid = this.book.best('bid', 'external');
    const extAsk = this.book.best('ask', 'external');
    const mid = bookBid !== null && bookAsk !== null ? (bookBid + bookAsk) / 2 : fair;
    const marketSpreadBps = bookBid !== null && bookAsk !== null ? ((bookAsk - bookBid) / mid) * 10000 : null;

    const bids = this.book.levels('bid', { limit: 10 }).map((l) => ({
      price: l.price,
      qty: roundTo(l.qty, 4), external: roundTo(l.external, 4), mm: roundTo(l.mm, 4),
      base: roundTo(l.base, 4), cleanup: roundTo(l.cleanup, 4), twap: roundTo(l.twap || 0, 4),
    }));
    const asks = this.book.levels('ask', { limit: 10 }).map((l) => ({
      price: l.price,
      qty: roundTo(l.qty, 4), external: roundTo(l.external, 4), mm: roundTo(l.mm, 4),
      base: roundTo(l.base, 4), cleanup: roundTo(l.cleanup, 4), twap: roundTo(l.twap || 0, 4),
    }));

    const lastTrade = this.trades.length ? this.trades[this.trades.length - 1] : null;
    let scenarioInfo = { active: false };
    if (this.scenario) {
      const sc = this.scenario;
      const elapsed = clamp(this.t - sc.startAt, 0, sc.durationMs);
      scenarioInfo = {
        active: true,
        id: sc.id, name: sc.name, icon: sc.icon, tone: sc.tone, description: sc.description,
        intensity: sc.intensity, startAt: sc.startAt, durationMs: sc.durationMs,
        elapsedMs: elapsed, remainingMs: Math.max(0, sc.durationMs - elapsed),
        progress: elapsed / sc.durationMs, startFair: sc.startFair,
        remainingAuto: this.autoStress && this.autoNextAt !== null ? Math.max(0, this.autoNextAt - this.t) : null,
      };
    }

    const ownBid = this.lastQuotes.bid;
    const ownAsk = this.lastQuotes.ask;
    const ownSpreadBps = this.lastQuotes.spreadBps;
    const ownDepth = this.lastOwnDepth;
    const st = status || {};
    const stats = this.orderManager.stats;

    const rb = (v) => roundTo(v, 2);
    const roundBand = (band) => ({
      bid: { total: rb(band.bid.total), own: rb(band.bid.own), external: rb(band.bid.external), ownSharePct: roundTo(band.bid.ownSharePct, 2) },
      ask: { total: rb(band.ask.total), own: rb(band.ask.own), external: rb(band.ask.external), ownSharePct: roundTo(band.ask.ownSharePct, 2) },
      total: { total: rb(band.total.total), own: rb(band.total.own), external: rb(band.total.external), ownSharePct: roundTo(band.total.ownSharePct, 2) },
    });
    const rawBands = this.lastDepthBands || this._computeDepthByBand(mid);
    const depthBands = { p1: roundBand(rawBands.p1), p2: roundBand(rawBands.p2), p5: roundBand(rawBands.p5) };
    const roundMetaDepth = (raw) => {
      const src = raw || rawBands;
      const out = {};
      for (const key of ['p1', 'p2', 'p5']) {
        out[key] = {
          bid: rb(src[key].bid), ask: rb(src[key].ask), total: rb(src[key].total),
        };
      }
      return out;
    };
    const ref = this.reference;
    const vol24 = this.volume24h;
    const ownShare24 = vol24.totalQuote > 1e-9 ? (vol24.ownQuote / vol24.totalQuote) * 100 : 0;
    const twapJobs = this.twap.snapshot(this.t);
    const twapActive = twapJobs.filter((j) => j.status === 'running' || j.status === 'paused').length;
    let twapBuyDaily = 0;
    let twapSellDaily = 0;
    for (const j of twapJobs) {
      if (j.side === 'buy') twapBuyDaily += j.dailyUsedQuote || 0;
      else twapSellDaily += j.dailyUsedQuote || 0;
    }
    const feedInfo = this._currentFeed();
    const inventoryMtm = mark.totalPnl - mark.edgeVsFair + mark.feesPaid;
    const kpiOut = this.kpiStatus || {
      overall: 'amber',
      status: { spread: 'amber', depth: 'amber', volume: 'amber' },
      rules: {
        spread: { value: ownSpreadBps, limit: cfg.kpiRuleMaxSpreadBps, unit: 'bps', status: 'amber', higherIsBetter: false },
        depth: { value: ownDepth.total, limit: cfg.kpiRuleMinDepth2Pct, unit: 'USDT', status: 'amber', higherIsBetter: true },
        volume: { value: vol24.totalQuote, limit: cfg.kpiRuleMinVolume24h, unit: 'USDT', status: 'amber', higherIsBetter: true },
      },
      controller: { enabled: !!cfg.kpiControllerEnabled, active: false, spreadTightenMult: 1, sizeBoostMult: 1, notes: [] },
    };

    return {
      now: Date.now(),
      speed: runtime.speed ?? 1,
      running: runtime.running ?? true,
      reference: {
        price: roundTo(ref.price, 6),
        ageMs: roundTo(ref.ageMs, 0),
        deviationBps: roundTo(ref.deviationBps, 2),
        stale: !!ref.stale,
        lastUpdateT: ref.lastUpdateT,
        syncEnabled: !!cfg.referenceSyncEnabled,
        followSpeedPct: cfg.referenceFollowSpeedPct,
        noiseBps: cfg.referenceNoiseBps,
        staleMs: cfg.referenceStaleMs,
        maxDeviationBps: cfg.referenceMaxDeviationBps,
        source: 'simulated weighted index (3 reference venues)',
        venues: [
          { name: 'Ref venue A', weightPct: 45, price: roundTo(ref.price * 1.0003, 6) },
          { name: 'Ref venue B', weightPct: 35, price: roundTo(ref.price, 6) },
          { name: 'Ref venue C', weightPct: 20, price: roundTo(ref.price * 0.9992, 6) },
        ],
      },
      feed: {
        wsConnected: feedInfo.wsConnected,
        wsDown: !!this.feed.wsDown,
        bookAgeMs: roundTo(feedInfo.bookAgeMs, 0),
        staleBook: !!this.feed.staleBook,
        staleReference: !!this.feed.staleReference,
        clockSkewMs: feedInfo.clockSkewMs,
      },
      kpi: kpiOut,
      twap: {
        active: twapActive,
        jobs: twapJobs,
        day: Math.floor(this.t / 86400000) + 1,
        buyDailyUsedQuote: roundTo(twapBuyDaily, 2),
        sellDailyUsedQuote: roundTo(twapSellDaily, 2),
      },
      audit: { count: this.auditLog.size, lastId: this.auditLog.entries.length ? this.auditLog.entries[this.auditLog.entries.length - 1].id : 0 },
      watchdog: runtime.watchdog || null,
      realMarket: this.realFeed?.enabled
        ? { ...this.realFeed, price: roundTo(this.realFeed.price, 6) }
        : { enabled: false },
      session: {
        pair: PAIR.symbol, base: PAIR.base, quote: PAIR.quote,
        tickSize: PAIR.tickSize, priceDecimals: PAIR.priceDecimals, qtyDecimals: PAIR.qtyDecimals,
        seed: this.seed, t: this.t, tick: this.tick, tickMs: this.tickMs,
        initialPrice: cfg.initialPrice, initialBase: cfg.initialBase, initialQuote: cfg.initialQuote,
      },
      market: {
        fair: roundTo(fair, 6),
        mid: roundTo(mid, 6),
        bestBid: bookBid, bestAsk: bookAsk,
        extBestBid: extBid, extBestAsk: extAsk,
        spreadBps: marketSpreadBps === null ? null : roundTo(marketSpreadBps, 2),
        lastTradePrice: lastTrade ? lastTrade.price : fair,
        changePct: roundTo(((fair - cfg.initialPrice) / cfg.initialPrice) * 100, 3),
        high: roundTo(this.sessionHigh, 6),
        low: roundTo(this.sessionLow, 6),
        flow: {
          liquidity: roundTo(this.props.liq, 3),
          flowBias: roundTo(this.props.flow, 3),
          flowMult: roundTo(this.props.flowMult, 3),
          phase: this.props.phase || 'natural',
        },
      },
      scenario: {
        ...scenarioInfo,
        autoStress: this.autoStress,
        autoNextInMs: this.autoStress && this.autoNextAt !== null ? Math.max(0, this.autoNextAt - this.t) : null,
      },
      book: { bids, asks },
      candles: this.candles.slice(-150).map((c) => ({
        t: c.t, o: roundTo(c.o, 6), h: roundTo(c.h, 6), l: roundTo(c.l, 6), c: roundTo(c.c, 6),
        v: roundTo(c.v, 4), notional: roundTo(c.notional, 2),
      })),
      trades: this.trades.slice(-24).reverse().map((tr) => ({
        id: tr.id, t: tr.t, takerSide: tr.takerSide, price: tr.price, qty: roundTo(tr.qty, 4),
        notional: roundTo(tr.notional, 2), own: tr.own, tag: tr.tag, jobId: tr.jobId ?? null, mmSide: tr.mmSide,
      })),
      fills: this.fills.slice(-30).reverse().map((f) => ({
        id: f.id, t: f.t, side: f.side, price: f.price, qty: roundTo(f.qty, 4),
        notional: roundTo(f.notional, 2), tag: f.tag, jobId: f.jobId ?? null, level: f.level,
        edge: roundTo(f.edge, 4), fee: roundTo(f.fee, 4), fair: f.fair,
      })),
      events: this.events.slice(-60).reverse().map((e) => ({ ...e })),
      equityCurve: this.equityCurve.map((p) => ({
        t: p.t, equity: roundTo(p.equity, 2), pnl: roundTo(p.pnl, 2), fair: p.fair,
      })),
      bot: {
        state: st.state || 'ACTIVE',
        reason: st.reason || '',
        paused: this.risk.userPaused,
        locked: this.risk.locked,
        stateSinceText: secs((st.breaker?.remainingMs) || 0),
        params: { ...cfg },
        meta: {
          quoting: !!meta.quoting,
          reservation: roundTo(meta.reservation ?? fair, 6),
          skewFrac: roundTo(meta.skewFrac ?? 0, 4),
          skewBps: roundTo(meta.skewBps ?? 0, 2),
          halfSpreadBps: roundTo(meta.halfSpreadBps ?? 0, 2),
          cleanupEnabled: !!meta.cleanupEnabled,
          cleanupSuspended: !!meta.cleanupSuspended,
          cleanupRangeBps: meta.cleanupRangeBps ?? cfg.cleanupRangeBps,
          maxCleanupLevels: meta.maxCleanupLevels ?? 0,
          gapsFilled: meta.gapsFilled ?? 0,
          desiredBase: meta.desiredBase ?? 0,
          desiredCleanup: meta.desiredCleanup ?? 0,
          priceSource: meta.priceSource || 'fair',
          referencePrice: meta.referencePrice ?? null,
          referenceDeviationBps: meta.referenceDeviationBps ?? null,
          controlSpreadTighten: meta.controlSpreadTighten ?? 1,
          controlSizeBoost: meta.controlSizeBoost ?? 1,
          depthShaper: meta.depthShaper || { enabled: !!cfg.depthShaperEnabled, active: false, multBid: 1, multAsk: 1 },
          depth: roundMetaDepth(meta.depth),
        },
        counts: {
          base: meta.quoting ? stats.baseOrders : 0,
          cleanup: meta.quoting ? stats.cleanupOrders : 0,
          twap: stats.twapOrders,
          open: stats.baseOrders + stats.cleanupOrders + stats.twapOrders,
          placed: stats.placed,
          cancelled: stats.cancelled,
          kept: stats.kept,
          rejectedPostOnly: stats.rejectedPostOnly,
          rejectedMaxOrders: stats.rejectedMaxOrders,
          rejectedPreTrade: stats.rejectedPreTrade,
          rejectedMaxOrderNotional: stats.rejectedMaxOrderNotional,
          rejectedMaxTotalNotional: stats.rejectedMaxTotalNotional,
          rejectedRateLimit: stats.rejectedRateLimit,
          rejects: { ...stats.rejects },
          maxOpen: stats.maxOpenOrders,
        },
      },
      risk: {
        state: st.state || 'ACTIVE',
        reason: st.reason || '',
        anchor: st.anchor ?? this.anchorPrice,
        breaker: st.breaker || {
          active: false, remainingMs: 0, windowMs: cfg.volatilityWindowMs,
          thresholdBps: cfg.volatilityThresholdBps, signedReturnBps: 0, absReturnBps: 0,
          action: cfg.breakerAction, widenMult: cfg.breakerWidenMult, sizeMult: cfg.breakerSizeMult,
          cooldownMs: cfg.breakerCooldownMs, trips: 0,
        },
        band: st.band || {
          floor: this.anchorPrice * (1 - cfg.priceBandPct / 100),
          ceiling: this.anchorPrice * (1 + cfg.priceBandPct / 100),
          bandPct: cfg.priceBandPct, outside: false,
        },
        inventory: st.inventory || {
          ratioPct: mark.inventoryRatioPct, targetPct: cfg.inventoryTargetPct,
          maxDeviationPp: cfg.maxInventoryDeviationPct,
          deviationPp: mark.inventoryRatioPct - cfg.inventoryTargetPct,
          blockBids: false, blockAsks: false,
          skewFrac: inventorySkew(mark.inventoryRatioPct, cfg),
        },
        killSwitch: st.killSwitch || {
          locked: this.risk.locked, scopes: { ...this.risk.killLocks }, active: this.risk.activeKillScopes(),
        },
        dataGuard: st.dataGuard || {
          active: false, reasons: [], wsConnected: feedInfo.wsConnected, bookAgeMs: feedInfo.bookAgeMs,
          clockSkewMs: feedInfo.clockSkewMs, staleMs: cfg.dataStaleMs, maxClockSkewMs: cfg.maxClockSkewMs,
        },
        drawdown: st.drawdown || {
          latched: false, active: false, drawdownPct: 0, peakEquity: null, dayStartEquity: null,
          limitPct: cfg.maxDailyDrawdownPct,
        },
        reference: st.reference || {
          enabled: !!cfg.referenceSyncEnabled, guardActive: false, reasons: [], stale: !!ref.stale,
          ageMs: ref.ageMs, price: ref.price, deviationBps: ref.deviationBps,
          maxDeviationBps: cfg.referenceMaxDeviationBps, staleMs: cfg.referenceStaleMs,
          followSpeedPct: cfg.referenceFollowSpeedPct,
        },
      },
      portfolio: {
        base: roundTo(mark.base, 4),
        quote: roundTo(mark.quote, 4),
        baseValue: roundTo(mark.baseValue, 2),
        equity: roundTo(mark.equity, 2),
        initialEquity: mark.initialEquity,
        totalPnl: roundTo(mark.totalPnl, 2),
        totalPnlPct: roundTo(mark.totalPnlPct, 3),
        realizedPnl: roundTo(mark.realizedPnl, 2),
        unrealizedPnl: roundTo(mark.unrealizedPnl, 2),
        feesPaid: roundTo(mark.feesPaid, 2),
        edgeVsFair: roundTo(mark.edgeVsFair, 2),
        avgCost: roundTo(mark.avgCost, 6),
        inventoryRatioPct: roundTo(mark.inventoryRatioPct, 3),
        volumeQuote: roundTo(mark.volumeQuote, 2),
        fillCount: mark.fillCount,
        baseFillCount: mark.baseFillCount,
        cleanupFillCount: mark.cleanupFillCount,
        twapFillCount: mark.twapFillCount,
        buyQty: roundTo(mark.buyQty, 4),
        sellQty: roundTo(mark.sellQty, 4),
        netTokensBought: roundTo(mark.buyQty - mark.sellQty, 4),
        twapBuyQty: roundTo(mark.twapBuyQty, 4),
        twapSellQty: roundTo(mark.twapSellQty, 4),
        twapBuyQuote: roundTo(mark.twapBuyQuote, 2),
        twapSellQuote: roundTo(mark.twapSellQuote, 2),
        pnlAttribution: {
          spreadCapture: roundTo(mark.edgeVsFair, 2),
          fees: roundTo(-mark.feesPaid, 2),
          inventoryMtm: roundTo(inventoryMtm, 2),
          total: roundTo(mark.totalPnl, 2),
        },
      },
      metrics: {
        quoteUptimePct: kpi.samples > 0 ? roundTo((kpi.twoSidedSamples / kpi.samples) * 100, 2) : 0,
        spreadUptimePct: kpi.samples > 0 ? roundTo((kpi.spreadOkSamples / kpi.samples) * 100, 2) : 0,
        spreadSlaBps: cfg.spreadSlaBps,
        samples: kpi.samples,
        quoteSpreadBps: ownSpreadBps === null ? null : roundTo(ownSpreadBps, 2),
        ownBid, ownAsk,
        depth2Pct: {
          bid: roundTo(ownDepth.bid, 2), ask: roundTo(ownDepth.ask, 2), total: roundTo(ownDepth.total, 2),
        },
        depthBands,
        volumeQuote: roundTo(mark.volumeQuote, 2),
        volume24h: {
          totalQuote: roundTo(vol24.totalQuote, 2),
          ownQuote: roundTo(vol24.ownQuote, 2),
          ownSharePct: roundTo(ownShare24, 2),
          trades: vol24.trades,
        },
        netFlow: {
          boughtQty: roundTo(mark.buyQty, 4),
          soldQty: roundTo(mark.sellQty, 4),
          netTokensBought: roundTo(mark.buyQty - mark.sellQty, 4),
          twapBuyQty: roundTo(mark.twapBuyQty, 4),
          twapSellQty: roundTo(mark.twapSellQty, 4),
          twapBuyQuote: roundTo(mark.twapBuyQuote, 2),
          twapSellQuote: roundTo(mark.twapSellQuote, 2),
        },
        pnlAttribution: {
          spreadCapture: roundTo(mark.edgeVsFair, 2),
          fees: roundTo(-mark.feesPaid, 2),
          inventoryMtm: roundTo(inventoryMtm, 2),
          total: roundTo(mark.totalPnl, 2),
        },
        crossVenueParity: {
          primaryVenues: 1,
          referenceSources: 3,
          gapBps: roundTo(ref.deviationBps, 2),
          absGapBps: roundTo(Math.abs(ref.deviationBps), 2),
          note: 'Single simulated venue vs simulated 3-source reference index (no live venues in the lab).',
        },
        totalVolumeQuote: roundTo(this.totalVolumeQuote, 2),
        totalTrades: this.totalTradeCount,
        totalFills: this.totalFillCount,
        fills: {
          total: mark.fillCount, base: mark.baseFillCount, cleanup: mark.cleanupFillCount, twap: mark.twapFillCount,
        },
      },
    };
  }
}
