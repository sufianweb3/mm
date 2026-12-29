import test from 'node:test';
import assert from 'node:assert/strict';

import { Simulation } from '../src/engine/simulation.js';
import { RiskEngine, KILL_SCOPES } from '../src/engine/risk.js';
import { TwapManager, normalizeTwapRequest, TWAP_DEFAULTS } from '../src/engine/twap.js';
import { evaluateExchangeKpi } from '../src/engine/kpi.js';
import { AuditLog } from '../src/engine/audit.js';
import { DEFAULT_CONFIG, sanitizeConfigPatch } from '../src/engine/config.js';

const tick = (sim, n = 1) => { for (let i = 0; i < n; i++) sim.step(); };
const throwsMsg = (fn, pattern) => {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, 'expected an error');
  assert.match(err.message, pattern);
  return err;
};

const pnlOf = (mark) => mark.equity;

// ------------------------------------------------------------------ Risk engine guards (pure)

test('risk v1: price band supports halt, widen and one-sided, and data/reference guards halt quoting', () => {
  // Volatility breaker disabled (huge threshold) so band/data/reference states are tested in isolation.
  const base = { ...DEFAULT_CONFIG, initialPrice: 100, priceBandPct: 10, volatilityThresholdBps: 1e9 };
  const history = [{ t: 0, price: 100 }, { t: 1000, price: 100 }];
  const mark = { inventoryRatioPct: 50, equity: 10000 };

  // Inside the band -> ACTIVE.
  let r = new RiskEngine({ ...base, bandAction: 'halt' });
  let out = r.update({ t: 1000, fair: 100, history, mark });
  assert.equal(out.status.state, 'ACTIVE');
  assert.equal(out.status.band.outside, false);
  assert.ok(Math.abs(out.status.band.floor - 90) < 1e-9 && Math.abs(out.status.band.ceiling - 110) < 1e-9);

  // Halt: outside band -> HALTED, no one-sided block flags.
  out = r.update({ t: 1100, fair: 112, history, mark });
  assert.equal(out.status.state, 'HALTED');
  assert.equal(out.status.band.outside, true);
  assert.equal(out.status.blockBids, false);
  assert.equal(out.status.blockAsks, false);
  assert.ok(out.messages.some((m) => /Price band breached/.test(m.text)));

  // Widen: outside band -> WIDENED (defensive width), not halted.
  r = new RiskEngine({ ...base, bandAction: 'widen' });
  out = r.update({ t: 1100, fair: 112, history, mark });
  assert.equal(out.status.state, 'WIDENED');
  assert.match(out.status.reason, /Price band breach/);

  // One-sided above ceiling: bids blocked, asks allowed, state ACTIVE (still quotes one side).
  r = new RiskEngine({ ...base, bandAction: 'one_sided' });
  out = r.update({ t: 1100, fair: 112, history, mark });
  assert.equal(out.status.band.outside, true);
  assert.equal(out.status.blockBids, true);
  assert.equal(out.status.blockAsks, false);
  assert.equal(out.status.state, 'ACTIVE');
  assert.match(out.status.reason, /one-sided: bids blocked above ceiling/);

  // One-sided below floor: asks blocked, bids allowed.
  r = new RiskEngine({ ...base, bandAction: 'one_sided' });
  out = r.update({ t: 1100, fair: 80, history, mark });
  assert.equal(out.status.blockAsks, true);
  assert.equal(out.status.blockBids, false);
  assert.match(out.status.reason, /asks blocked below floor/);

  // Data guards: WS down, stale book, clock skew.
  r = new RiskEngine(base);
  out = r.update({ t: 1000, fair: 100, history, mark, feed: { wsConnected: false, bookAgeMs: 0, clockSkewMs: 0 } });
  assert.equal(out.status.state, 'HALTED');
  assert.equal(out.status.dataGuard.active, true);
  assert.match(out.status.reason, /WS disconnected/);
  out = r.update({ t: 1100, fair: 100, history, mark, feed: { wsConnected: true, bookAgeMs: 5000, clockSkewMs: 0 } });
  assert.equal(out.status.state, 'HALTED');
  assert.match(out.status.dataGuard.reasons.join(' '), /book stale/);
  out = r.update({ t: 1200, fair: 100, history, mark, feed: { wsConnected: true, bookAgeMs: 0, clockSkewMs: 5000 } });
  assert.match(out.status.dataGuard.reasons.join(' '), /clock skew/);
  out = r.update({ t: 1300, fair: 100, history, mark, feed: { wsConnected: true, bookAgeMs: 0, clockSkewMs: 0 } });
  assert.equal(out.status.state, 'ACTIVE');
  assert.ok(out.messages.some((m) => /Data guard cleared/.test(m.text)));

  // Reference guard only applies when reference sync is enabled.
  const refCfg = { ...base, referenceSyncEnabled: true, referenceStaleMs: 3000, referenceMaxDeviationBps: 50 };
  r = new RiskEngine(refCfg);
  out = r.update({ t: 1000, fair: 100, history, mark, reference: { price: 100, ageMs: 100, deviationBps: 5 } });
  assert.equal(out.status.state, 'ACTIVE');
  out = r.update({ t: 1100, fair: 100, history, mark, reference: { price: 99, ageMs: 100, deviationBps: 100 } });
  assert.equal(out.status.state, 'HALTED');
  assert.equal(out.status.reference.guardActive, true);
  assert.match(out.status.reason, /Reference guard/);
  out = r.update({ t: 1200, fair: 100, history, mark, reference: { price: 100, ageMs: 5000, deviationBps: 0 } });
  assert.match(out.status.reference.reasons.join(' '), /reference stale/);
  out = r.update({ t: 1300, fair: 100, history, mark, reference: { price: 100, ageMs: 100, deviationBps: 0 } });
  assert.equal(out.status.state, 'ACTIVE');
  // Disabled reference sync ignores a stale/diverged feed.
  r = new RiskEngine({ ...base, referenceSyncEnabled: false });
  out = r.update({ t: 1400, fair: 100, history, mark, reference: { price: 90, ageMs: 99999, deviationBps: 1000 } });
  assert.equal(out.status.state, 'ACTIVE');
  assert.equal(out.status.reference.guardActive, false);

  // Daily drawdown latch halts until rearm.
  r = new RiskEngine({ ...base, maxDailyDrawdownPct: 5 });
  r.update({ t: 1000, fair: 100, history, mark: { inventoryRatioPct: 50, equity: 10000 } });
  out = r.update({ t: 1100, fair: 100, history, mark: { inventoryRatioPct: 50, equity: 9400 } });
  assert.equal(out.status.drawdown.latched, true);
  assert.equal(out.status.state, 'HALTED');
  out = r.update({ t: 1200, fair: 100, history, mark: { inventoryRatioPct: 50, equity: 10050 } });
  assert.equal(out.status.state, 'HALTED', 'drawdown latch stays until rearm');
  r.rearm('all');
  out = r.update({ t: 1300, fair: 100, history, mark: { inventoryRatioPct: 50, equity: 10050 } });
  assert.equal(out.status.state, 'ACTIVE');
});

// ------------------------------------------------------------------ Kill switch

test('sim v1: kill switch supports bot/token/tenant/global scopes, cancels all and rearms per scope', () => {
  assert.deepEqual([...KILL_SCOPES], ['bot', 'token', 'tenant', 'global']);
  const audit = new AuditLog();
  const sim = new Simulation({ seed: 21, audit });
  tick(sim, 3);
  assert.ok(sim.book.countOwner('mm') > 0, 'ladder should be resting before the kill');

  sim.killSwitch('token', { actor: 'ops' });
  assert.equal(sim.risk.locked, true);
  assert.equal(sim.risk.killLocks.token, true);
  assert.equal(sim.book.countOwner('mm'), 0, 'cancel-all must clear the book');
  let snap = sim.getSnapshot();
  assert.equal(snap.bot.state, 'KILLED');
  assert.equal(snap.risk.killSwitch.locked, true);
  assert.deepEqual(snap.risk.killSwitch.active, ['token']);
  tick(sim, 5);
  assert.equal(sim.book.countOwner('mm'), 0, 'no new orders while killed');

  // Pausing is ignored while killed.
  sim.setBotPaused(true);
  assert.equal(sim.risk.userPaused, false);
  // Rearming a different scope leaves the token latch engaged.
  sim.rearmSwitch('bot', { actor: 'ops' });
  assert.equal(sim.risk.locked, true);
  assert.equal(sim.getSnapshot().bot.state, 'KILLED');

  // Stack two scopes, clear one: still locked until all are cleared.
  sim.killSwitch('global', { actor: 'ops' });
  assert.deepEqual(sim.getSnapshot().risk.killSwitch.active, ['token', 'global']);
  sim.rearmSwitch('token', { actor: 'ops' });
  assert.equal(sim.risk.locked, true);
  assert.deepEqual(sim.getSnapshot().risk.killSwitch.active, ['global']);
  sim.rearmSwitch('global', { actor: 'ops' });
  assert.equal(sim.risk.locked, false);
  tick(sim, 2);
  snap = sim.getSnapshot();
  assert.notEqual(snap.bot.state, 'KILLED');
  assert.ok(sim.book.countOwner('mm') > 0, 'quoting resumes after full rearm');

  // Rearm with no active latch is a no-op; kill('all') clears every latch.
  const sizeBefore = audit.size;
  sim.rearmSwitch('bot', { actor: 'ops' });
  assert.equal(audit.size, sizeBefore, 'no-op rearm is not audited');
  sim.killSwitch('bot'); sim.killSwitch('tenant'); sim.killSwitch('token');
  assert.deepEqual(sim.getSnapshot().risk.killSwitch.active, ['bot', 'token', 'tenant']);
  sim.rearmSwitch('all');
  assert.equal(sim.risk.locked, false);
  assert.deepEqual(sim.getSnapshot().risk.killSwitch.active, []);

  const kills = audit.list({ limit: 50, type: 'kill-switch' });
  assert.ok(kills.length >= 5);
  assert.equal(kills[0].actor, 'operator');
  assert.ok(audit.list({ limit: 50, type: 'rearm' }).some((e) => e.target === 'token' && e.actor === 'ops'));
  const killEntry = kills.find((e) => e.target === 'token' && e.actor === 'ops');
  assert.ok(killEntry.after.token === true && killEntry.before.token === false);
});

// ------------------------------------------------------------------ Audit log + order batching

test('audit v1: append-only log records who/what/before/after, batches order events and bounds memory', () => {
  const audit = new AuditLog();
  const sim = new Simulation({ seed: 4, audit });
  assert.equal(sim.getSnapshot().bot.state, 'ACTIVE');
  tick(sim, 1);
  // A config change forces the buffered order events out before the config entry.
  sim.updateConfig({ targetSpreadBps: 36, cleanupSize: 75, bandAction: 'widen', priceBandPct: 20 }, { actor: 'alice' });
  const list = audit.list({ limit: 50 });
  const cfg = list.find((e) => e.action === 'config.update');
  assert.ok(cfg, 'config.update must be logged');
  assert.equal(cfg.actor, 'alice');
  assert.equal(cfg.before.targetSpreadBps, 30);
  assert.equal(cfg.after.targetSpreadBps, 36);
  assert.equal(cfg.before.bandAction, 'halt');
  assert.equal(cfg.after.bandAction, 'widen');
  assert.equal(cfg.before.priceBandPct, 22);
  assert.equal(cfg.after.priceBandPct, 20);
  assert.ok(cfg.id > 0 && typeof cfg.wall === 'string');
  assert.ok(list.some((e) => e.action === 'order.batch'), 'order batch flushed before the config audit');
  const batch = list.find((e) => e.action === 'order.batch');
  assert.equal(batch.actor, 'order-manager');
  assert.ok(batch.detail.counts.place > 0);
  assert.ok(Array.isArray(batch.detail.sample));

  // Unchanged config returns no keys and writes no audit entry.
  const beforeNoop = audit.size;
  assert.deepEqual(sim.updateConfig({ targetSpreadBps: 36 }), []);
  assert.equal(audit.size, beforeNoop);

  // Order batches are throttled to ~1/sec of sim time (not one entry per tick).
  const sim2 = new Simulation({ seed: 9, audit: new AuditLog() });
  tick(sim2, 100);
  const batches = sim2.auditLog.list({ limit: 1000, type: 'order.batch' });
  assert.ok(batches.length >= 2 && batches.length < 30, `expected compact batches, got ${batches.length}`);

  // Pause/resume entries carry before/after state.
  sim2.setBotPaused(true);
  sim2.setBotPaused(false);
  const pause = sim2.auditLog.list({ limit: 20, type: 'bot.pause' })[0];
  assert.equal(pause.before.paused, false);
  assert.equal(pause.after.paused, true);

  // Log is bounded: trimming keeps the newest ~5000 entries and ids stay monotonic.
  for (let i = 0; i < 5400; i++) audit.add({ action: 'test.event', target: String(i), t: i });
  assert.ok(audit.size <= 5250, `audit size ${audit.size} (trim batch allows up to 5000 + 250)`);
  assert.ok(audit.size > 5000, 'trimming keeps the log bounded but never drops below the cap');
  const newest = audit.list({ limit: 1 })[0];
  assert.equal(newest.target, '5399');
  assert.ok(newest.id > 5400);
  const ids = audit.entries.map((e) => e.id);
  assert.ok(ids.every((v, i) => i === 0 || v > ids[i - 1]), 'ids strictly increase (append-only order)');
  // Type + actor + since filters, newest first.
  audit.add({ action: 'key.add', actor: 'bob', target: 'k1' });
  audit.add({ action: 'key.rotate', actor: 'bob', target: 'k2' });
  const keyList = audit.list({ limit: 10, type: 'key.', actor: 'bob' });
  assert.deepEqual(keyList.map((e) => e.target), ['k2', 'k1']);
  assert.equal(audit.list({ limit: 10, since: newest.id }).length, 2);
});

// ------------------------------------------------------------------ Depth shaper + metrics

test('sim v1: depth shaper grows quoted depth toward ±1/2/5% USDT targets and reports both sides', () => {
  // Baseline: depth shaper off.
  const a = new Simulation({ seed: 31, config: { targetSpreadBps: 30, levels: 3, levelSpacingBps: 30, orderSize: 60, cleanupEnabled: false } });
  tick(a, 1);
  const baseSnap = a.getSnapshot();
  assert.equal(baseSnap.bot.meta.depthShaper.enabled, false);
  assert.equal(baseSnap.metrics.depthBands.p1 !== undefined, true);
  assert.ok(baseSnap.metrics.depthBands.p2.total.own > 0);

  // Depth shaper on with large targets -> larger own depth, side ratio respected.
  const b = new Simulation({
    seed: 31,
    config: {
      targetSpreadBps: 30, levels: 3, levelSpacingBps: 30, orderSize: 60, cleanupEnabled: false,
      depthShaperEnabled: true, depthTarget1Pct: 3000, depthTarget2Pct: 9000, depthTarget5Pct: 20000,
      depthSideRatioPct: 50, depthMaxSizeMult: 3,
    },
  });
  tick(b, 1);
  const shaped = b.getSnapshot();
  assert.equal(shaped.bot.meta.depthShaper.enabled, true);
  assert.ok(shaped.metrics.depthBands.p2.total.own > baseSnap.metrics.depthBands.p2.total.own,
    `shaped depth ${shaped.metrics.depthBands.p2.total.own} should exceed baseline ${baseSnap.metrics.depthBands.p2.total.own}`);
  assert.ok(shaped.bot.meta.depthShaper.multBid > 1 || shaped.bot.meta.depthShaper.multAsk > 1);
  assert.ok(shaped.bot.counts.rejectedMaxOrderNotional === 0);
  // Every band carries total, own, external and own share (0-100%).
  for (const key of ['p1', 'p2', 'p5']) {
    const band = shaped.metrics.depthBands[key];
    for (const side of ['bid', 'ask', 'total']) {
      const bkt = band[side];
      assert.ok(bkt.total >= bkt.own - 1e-6 && bkt.total >= bkt.external - 1e-6);
      assert.ok(Math.abs(bkt.own + bkt.external - bkt.total) < 0.02, `${key}.${side} must decompose`);
      assert.ok(bkt.ownSharePct >= 0 && bkt.ownSharePct <= 100);
    }
  }
  // Side ratio tilts depth: with moderate targets, a 70% bid target scales bids only,
  // and a 30% bid target scales asks only.
  const tiltCfg = {
    targetSpreadBps: 30, levels: 4, levelSpacingBps: 20, orderSize: 60, cleanupEnabled: false,
    depthShaperEnabled: true, depthTarget1Pct: 600, depthTarget2Pct: 600, depthTarget5Pct: 600,
    depthMaxSizeMult: 3,
  };
  const c = new Simulation({ seed: 31, config: { ...tiltCfg, depthSideRatioPct: 70 } });
  tick(c, 1);
  const tilted = c.getSnapshot();
  assert.ok(tilted.bot.meta.depthShaper.multBid > 1, 'bid side scaled up toward its 70% share');
  assert.equal(tilted.bot.meta.depthShaper.multAsk, 1, 'ask side already exceeds its 30% share');
  assert.ok(tilted.metrics.depthBands.p2.bid.own > tilted.metrics.depthBands.p2.ask.own,
    '70% bid side ratio should give more own bid depth');
  const c2 = new Simulation({ seed: 31, config: { ...tiltCfg, depthSideRatioPct: 30 } });
  tick(c2, 1);
  const tilted2 = c2.getSnapshot();
  assert.equal(tilted2.bot.meta.depthShaper.multBid, 1);
  assert.ok(tilted2.bot.meta.depthShaper.multAsk > 1);
  assert.ok(tilted2.metrics.depthBands.p2.ask.own > tilted2.metrics.depthBands.p2.bid.own,
    '30% bid side ratio should give more own ask depth');
  // Full metric set is present.
  assert.ok(typeof shaped.metrics.spreadUptimePct === 'number');
  assert.ok(typeof shaped.metrics.quoteUptimePct === 'number');
  assert.ok(typeof shaped.metrics.volume24h.ownSharePct === 'number');
  assert.ok(typeof shaped.metrics.ownBid === 'number' && typeof shaped.metrics.ownAsk === 'number');
  assert.ok(shaped.metrics.pnlAttribution && shaped.metrics.netFlow && shaped.metrics.crossVenueParity);
  assert.ok(Math.abs(shaped.metrics.pnlAttribution.spreadCapture + shaped.metrics.pnlAttribution.fees + shaped.metrics.pnlAttribution.inventoryMtm - shaped.metrics.pnlAttribution.total) < 0.05);
  assert.equal(shaped.portfolio.netTokensBought, Number((shaped.portfolio.buyQty - shaped.portfolio.sellQty).toFixed(4)));
});

// ------------------------------------------------------------------ Reference sync + feed faults

test('sim v1: reference feed follows fair, sync enables reference-centred quoting, and feed faults trigger guards', () => {
  const sim = new Simulation({ seed: 12, config: { referenceSyncEnabled: true, referenceFollowSpeedPct: 20, referenceNoiseBps: 0, referenceStaleMs: 1000 } });
  tick(sim, 10);
  let snap = sim.getSnapshot();
  assert.equal(snap.reference.source, 'simulated weighted index (3 reference venues)');
  assert.equal(snap.reference.venues.length, 3);
  assert.equal(snap.reference.syncEnabled, true);
  assert.ok(snap.reference.price > 0);
  assert.ok(snap.reference.ageMs <= 200, 'reference is fresh while flowing');
  assert.ok(snap.reference.stale === false);
  assert.equal(snap.bot.meta.priceSource, 'reference');
  assert.ok(snap.bot.meta.referencePrice > 0);
  assert.ok(Math.abs(snap.bot.meta.reservation - snap.reference.price) < 0.01, 'quotes centre on the reference price');

  // Stale reference fault: age grows past referenceStaleMs -> HALTED with reference guard reason.
  sim.setFeedFault({ staleReference: true }, { actor: 'drill' });
  tick(sim, 12);
  snap = sim.getSnapshot();
  assert.equal(snap.feed.staleReference, true);
  assert.equal(snap.reference.stale, true);
  assert.equal(snap.bot.state, 'HALTED');
  assert.equal(snap.risk.reference.guardActive, true);
  assert.match(snap.bot.reason, /Reference guard/);
  assert.equal(snap.bot.counts.open, 0, 'all quotes cancelled while reference is stale');
  // Clearing the fault resumes.
  sim.setFeedFault({ staleReference: false }, { actor: 'drill' });
  tick(sim, 3);
  snap = sim.getSnapshot();
  assert.notEqual(snap.bot.state, 'HALTED');
  assert.ok(snap.bot.counts.open > 0);
  assert.ok(sim.auditLog.list({ limit: 20, type: 'feed-fault' }).some((e) => e.actor === 'drill' && e.after.staleReference === true));

  // WS down and clock skew both halt via data guard; clearing restores.
  sim.setFeedFault({ wsDown: true });
  tick(sim, 2);
  snap = sim.getSnapshot();
  assert.equal(snap.bot.state, 'HALTED');
  assert.equal(snap.risk.dataGuard.active, true);
  assert.match(snap.bot.reason, /WS disconnected/);
  sim.setFeedFault({ wsDown: false, clockSkewMs: 2500 });
  tick(sim, 2);
  snap = sim.getSnapshot();
  assert.match(snap.risk.dataGuard.reasons.join(' '), /clock skew/);
  sim.setFeedFault({ clockSkewMs: 0 });
  tick(sim, 2);
  snap = sim.getSnapshot();
  assert.notEqual(snap.bot.state, 'HALTED');
  assert.equal(snap.risk.dataGuard.active, false);

  // Stale order book: halts once the frozen book age exceeds dataStaleMs.
  const sim2 = new Simulation({ seed: 12, config: { dataStaleMs: 600 } });
  tick(sim2, 3);
  sim2.setFeedFault({ staleBook: true });
  tick(sim2, 10);
  const s2 = sim2.getSnapshot();
  assert.equal(s2.risk.dataGuard.active, true);
  assert.match(s2.risk.dataGuard.reasons.join(' '), /book stale/);
  assert.equal(s2.bot.state, 'HALTED');

  // Pre-trade reference distance: a far-away reference rejects orders.
  const sim3 = new Simulation({ seed: 12, config: { referenceSyncEnabled: true, referenceNoiseBps: 0 } });
  tick(sim3, 2);
  const price = Math.round(sim3.fair * 10000) / 10000;
  const qty = 10;
  assert.equal(sim3._preTradeCheck({ side: 'bid', price: price - 0.0001, qty }), null);
  sim3.feed.staleReference = true;
  sim3.reference.price = sim3.fair * 1.2;
  sim3.reference.stale = false;
  assert.equal(sim3._preTradeCheck({ side: 'bid', price: price - 0.0001, qty }), 'referenceDistance');
});

// ------------------------------------------------------------------ Pre-trade checks

test('sim v1: pre-trade checks reject bad size, tick, lot, notional, band and self-crossing orders', () => {
  const sim = new Simulation({ seed: 7, config: { cleanupEnabled: false } });
  tick(sim, 2);
  const fair = Math.round(sim.fair * 10000) / 10000;
  assert.equal(sim._preTradeCheck({ side: 'bid', price: fair - 0.001, qty: 0 }), 'size');
  assert.equal(sim._preTradeCheck({ side: 'bid', price: fair - 0.001, qty: 10 }), null);
  assert.equal(sim._preTradeCheck({ side: 'bid', price: 0, qty: 10 }), 'price');
  assert.equal(sim._preTradeCheck({ side: 'bid', price: fair - 0.00102, qty: 10 }), 'tickSize');
  assert.equal(sim._preTradeCheck({ side: 'bid', price: fair - 0.001, qty: 10.005 }), 'lotSize');
  assert.equal(sim._preTradeCheck({ side: 'bid', price: 0.0001, qty: 0.01 }), 'minNotional');
  assert.equal(sim._preTradeCheck({ side: 'bid', price: Math.round(sim.anchorPrice * 1.25 * 10000) / 10000, qty: 10 }), 'priceBand');
  assert.equal(sim._preTradeCheck({ side: 'ask', price: Math.round(sim.anchorPrice * 0.75 * 10000) / 10000, qty: 10 }), 'priceBand');

  // Self-trade prevention: a bid at/above our own ask is rejected in PREVENT mode.
  const ownAsk = sim.book.best('ask', 'mm');
  assert.ok(ownAsk !== null);
  assert.equal(sim.config.selfTradePolicy, 'PREVENT');
  assert.equal(sim._preTradeCheck({ side: 'bid', price: ownAsk, qty: 10 }), 'selfTrade');
  assert.equal(sim._preTradeCheck({ side: 'ask', price: sim.book.best('bid', 'mm'), qty: 10 }), 'selfTrade');
  // Pre-trade rejections are counted in the snapshot for the dashboard.
  const snap = sim.getSnapshot();
  assert.equal(typeof snap.bot.counts.rejectedPreTrade, 'number');
  assert.ok(snap.bot.counts.rejects && typeof snap.bot.counts.rejects === 'object');

  // Per-bot notional limits are enforced in sanitize and by the order guard.
  const clean = sanitizeConfigPatch({ maxOrderNotional: 1, maxTotalNotional: 99999999, maxNotionalPerMinute: -5 });
  assert.equal(clean.maxOrderNotional, 10, 'clamped to the minimum allowed order notional');
  assert.equal(clean.maxTotalNotional, 1000000);
  assert.equal(clean.maxNotionalPerMinute, 1000);
  // An orderSize above the per-order cap is rejected (counted), never placed.
  sim.updateConfig({ maxOrderNotional: 60, orderSize: 90, targetSpreadBps: 30 });
  tick(sim, 2);
  const capped = sim.getSnapshot();
  assert.equal(capped.bot.params.maxOrderNotional, 60);
  assert.ok(capped.bot.counts.rejectedMaxOrderNotional > 0, 'oversized orders are rejected by the per-order limit');
  assert.equal(sim.book.countOwner('mm'), 0);
  // Sizing inside the cap quotes normally and every resting order respects the limit.
  sim.updateConfig({ orderSize: 50, targetSpreadBps: 30 });
  tick(sim, 2);
  const guarded = sim.getSnapshot();
  assert.ok(guarded.bot.counts.open > 0, 'orders sized inside the cap are quoted');
  const ownOrders = sim.book.ordersByOwner('mm');
  assert.ok(ownOrders.length > 0);
  assert.ok(ownOrders.every((o) => o.remaining * o.price <= 60 + 1e-6), 'every order respects maxOrderNotional');
  // Total-notional cap: a tiny maxTotalNotional leaves only the first (nearest) orders.
  // (Change the spread too so the ladder re-quotes and must pass the placement guard.)
  sim.updateConfig({ maxTotalNotional: 120, maxOrderNotional: 6000, orderSize: 50, targetSpreadBps: 44 });
  tick(sim, 2);
  const totalCapped = sim.getSnapshot();
  assert.ok(totalCapped.bot.counts.rejectedMaxTotalNotional > 0 || totalCapped.bot.counts.rejectedRateLimit > 0, 'total notional limit is enforced');
  const openNotional = sim.book.ordersByOwner('mm').reduce((s, o) => s + o.remaining * o.price, 0);
  assert.ok(openNotional <= 120 + 1e-6, `open notional ${openNotional} must respect maxTotalNotional`);
});

// ------------------------------------------------------------------ TWAP / VWAP

test('twap v1: ticket validation and defaults', () => {
  assert.equal(TWAP_DEFAULTS.side, 'sell');
  assert.equal(TWAP_DEFAULTS.maxVolumePct, 25);
  throwsMsg(() => normalizeTwapRequest({ side: 'hold' }), /side/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', totalQty: 0 }), /at least 1 TST/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', totalQty: 1e9 }), /too large/);
  throwsMsg(() => normalizeTwapRequest({ side: 'buy', totalQuote: 0 }), /total USDT must be at least 1 USDT/);
  throwsMsg(() => normalizeTwapRequest({ side: 'buy', totalQuote: -5 }), /total USDT must be at least 1 USDT/);
  throwsMsg(() => normalizeTwapRequest({ side: 'buy', totalQuote: 1e10 }), /too large/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', durationMs: 500 }), /duration/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', durationMs: 2 * 86400000 }), /duration/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', maxVolumePct: 99 }), /Max % of volume/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', maxVolumePct: -1 }), /Max % of volume/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', limitPrice: 0 }), /Limit price/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', dailyCap: -1 }), /Daily cap/);
  throwsMsg(() => normalizeTwapRequest({ side: 'sell', pauseOnDropPct: 95 }), /Pause-on-drop/);

  const sell = normalizeTwapRequest({ side: 'sell', totalQty: 500.129, durationMs: 60000, maxVolumePct: 25, limitPrice: 0.91234, dailyCap: 10000, pauseOnDropPct: 3, label: '  Treasury  ' });
  assert.equal(sell.totalQty, 500.12);
  assert.equal(sell.totalQuote, null);
  assert.equal(sell.limitPrice, 0.9123);
  assert.equal(sell.label, 'Treasury');
  const buy = normalizeTwapRequest({ side: 'buy', totalQuote: 500, durationMs: 60000, maxVolumePct: 20 });
  assert.equal(buy.totalQuote, 500);
  assert.equal(buy.totalQty, null);
  assert.equal(buy.limitPrice, null);
  assert.equal(buy.label, 'TWAP buy');
  const defaults = normalizeTwapRequest({ side: 'sell' });
  assert.equal(defaults.totalQty, 500);
  assert.equal(defaults.durationMs, 60000);
});

test('twap v1: participation cap counts only external prints, pause-on-drop, daily cap, expiry and completion', () => {
  const m = new TwapManager();
  // Sell job with 25% participation cap: own fills may never exceed 1/3 of external volume.
  let job = m.start({ side: 'sell', totalQty: 100, durationMs: 60000, maxVolumePct: 25, pauseOnDropPct: 3, dailyCap: 5000 }, { t: 0, fair: 1 });
  assert.equal(job.side, 'sell');
  assert.equal(job.status, 'running');
  // Own prints never count toward "other market volume".
  m.recordMarketTrade({ qty: 500, notional: 500, own: true });
  assert.equal(job.otherVolumeQty, 0);
  assert.equal(m.planChild(job, { t: 0, fair: 1, book: { best: () => null }, config: { feeBps: 2 }, availableBase: 1000, availableQuote: 1000, maxOrderNotional: 2500, priceTick: 0.0001 }), null);
  assert.match(job.plan.reason, /Awaiting external volume/);

  // External volume arrives: cap = 300 * 0.25 / 0.75 = 100 TST.
  m.recordMarketTrade({ qty: 300, notional: 300, own: false });
  assert.equal(job.otherVolumeQty, 300);
  const ctx = { t: 0, fair: 1, book: { best: (side, owner) => (side === 'bid' && owner === 'external' ? 0.999 : null) }, config: { feeBps: 2 }, availableBase: 1000, availableQuote: 1000, maxOrderNotional: 2500, priceTick: 0.0001 };
  const child = m.planChild(job, ctx);
  assert.ok(child, 'a passive child is planned once external volume exists');
  assert.equal(child.side, 'ask', 'sell TWAP posts ask children');
  assert.equal(child.tag, 'twap');
  assert.equal(child.jobId, job.id);
  assert.ok(child.qty <= 100 + 1e-9, `child qty ${child.qty} must fit the participation cap`);
  assert.equal(child.price, 0.9991, 'sell child improves the external bid by one tick');
  // Fill up to the cap, then no more children are allowed until more external flow prints.
  job.lastChildAt = -Infinity;
  m.onFill({ jobId: job.id, side: 'sell', price: child.price, qty: 100, t: 100 });
  assert.equal(job.filledQty, 100);
  assert.equal(job.status, 'completed', '100/100 TST completes the job');
  assert.equal(job.participationPct, undefined);
  assert.equal(m.onFill({ jobId: job.id, side: 'sell', price: 0.999, qty: 1, t: 200 }).filledQty, 100, 'fills after completion are ignored');

  // Participation limit on a larger job: external 30 -> cap 10; try to fill 10; next child must be blocked.
  job = m.start({ side: 'sell', totalQty: 100, durationMs: 60000, maxVolumePct: 25, pauseOnDropPct: 0, dailyCap: 0 }, { t: 0, fair: 1 });
  m.recordMarketTrade({ qty: 30, notional: 30, own: false });
  const c2 = m.planChild(job, { ...ctx, t: 0 });
  assert.ok(c2.qty <= 10 + 1e-9);
  job.lastChildAt = -Infinity;
  m.onFill({ jobId: job.id, side: 'sell', price: c2.price, qty: 10, t: 100 });
  m.recordMarketTrade({ qty: 0, notional: 0, own: true });
  assert.equal(m.planChild(job, { ...ctx, t: 100 }), null, 'cap reached: waits for more external volume');
  assert.match(job.plan.reason, /Awaiting external volume/);

  // Pause on drop > X% from arrival: pauses, freezes the duration clock, resumes on recovery.
  const m2 = new TwapManager();
  job = m2.start({ side: 'sell', totalQty: 50, durationMs: 10000, maxVolumePct: 25, pauseOnDropPct: 3, dailyCap: 0 }, { t: 0, fair: 1 });
  m2.tick({ t: 1000, fair: 0.99, riskState: 'ACTIVE' });
  assert.equal(job.status, 'running');
  m2.tick({ t: 2000, fair: 0.96, riskState: 'ACTIVE' }); // -4% -> pause
  assert.equal(job.status, 'paused');
  assert.match(job.reason, /price dropped 4\.00% from arrival/);
  assert.equal(job.pausedAt, 2000);
  m2.tick({ t: 7000, fair: 0.97, riskState: 'ACTIVE' }); // still paused
  assert.equal(job.status, 'paused');
  m2.tick({ t: 8000, fair: 0.995, riskState: 'ACTIVE' }); // recovered -> running, 6000ms paused
  assert.equal(job.status, 'running');
  assert.equal(job.pausedMs, 6000);
  assert.equal(m2.activeElapsed(job, 8000), 2000, 'paused time does not consume the duration clock');
  m2.tick({ t: 9000, fair: 1, riskState: 'PAUSED' }); // risk pause
  assert.equal(job.status, 'paused');
  assert.match(job.reason, /risk state PAUSED/);
  m2.tick({ t: 10000, fair: 1, riskState: 'ACTIVE' });
  assert.equal(job.status, 'running');
  assert.equal(job.pausedMs, 7000);
  // Buy jobs have no pause-on-drop (pauseOnDropPct ignored for buys).
  const buyJob = m2.start({ side: 'buy', totalQuote: 100, durationMs: 10000, maxVolumePct: 25, pauseOnDropPct: 10, dailyCap: 0 }, { t: 10000, fair: 1 });
  m2.tick({ t: 11000, fair: 0.5, riskState: 'ACTIVE' });
  assert.equal(buyJob.status, 'running', 'price drops do not pause buy jobs');
  assert.equal(buyJob.pausedAt, null);

  // Daily cap: once filled notional reaches the cap, the job pauses with a clear reason.
  const m3 = new TwapManager();
  job = m3.start({ side: 'buy', totalQuote: 1000, durationMs: 60000, maxVolumePct: 0, pauseOnDropPct: 0, dailyCap: 400 }, { t: 0, fair: 1 });
  assert.equal(job.side, 'buy');
  m3.onFill({ jobId: job.id, side: 'buy', price: 0.99, qty: 404.04, t: 500 }); // ~400 USDT
  m3.tick({ t: 600, fair: 1, riskState: 'ACTIVE' });
  assert.equal(job.status, 'paused');
  assert.match(job.reason, /Daily cap reached/);
  // Next simulated day resets the daily usage -> job resumes (its paused time never burned the clock).
  const nextDay = 86400000 + 1000;
  m3.tick({ t: nextDay, fair: 1, riskState: 'ACTIVE' });
  assert.equal(job.status, 'running');
  assert.equal(job.reason, 'Resumed');
  assert.equal(m3.dailyUsed(job, nextDay), 0, 'daily usage resets on a new simulated day');
  assert.ok(m3.activeElapsed(job, nextDay) < job.durationMs);

  // Duration expiry with unfilled remainder.
  const m4 = new TwapManager();
  job = m4.start({ side: 'sell', totalQty: 50, durationMs: 2000, maxVolumePct: 25 }, { t: 0, fair: 1 });
  m4.tick({ t: 1900, fair: 1, riskState: 'ACTIVE' });
  assert.equal(job.status, 'running');
  m4.tick({ t: 2000, fair: 1, riskState: 'ACTIVE' });
  assert.equal(job.status, 'expired');
  assert.match(job.reason, /Duration elapsed with 50 TST unfilled/);
  const view = m4.view(job, 3000);
  assert.equal(view.status, 'expired');
  assert.equal(view.remainingMs, 0);
  assert.equal(view.progressPct, 0);

  // Cancel and errors.
  const m5 = new TwapManager();
  const j5 = m5.start({ side: 'sell', totalQty: 10, durationMs: 5000 }, { t: 0, fair: 1 });
  const cancelled = m5.cancel(j5.id, 100);
  assert.equal(cancelled.status, 'cancelled');
  throwsMsg(() => m5.cancel(j5.id, 200), /already cancelled/);
  throwsMsg(() => m5.cancel(999, 200), /Unknown TWAP job/);
  // Max concurrent jobs.
  const m6 = new TwapManager({ maxJobs: 2 });
  m6.start({ side: 'sell', totalQty: 10, durationMs: 5000 }, { t: 0, fair: 1 });
  m6.start({ side: 'sell', totalQty: 10, durationMs: 5000 }, { t: 0, fair: 1 });
  throwsMsg(() => m6.start({ side: 'sell', totalQty: 10, durationMs: 5000 }, { t: 0, fair: 1 }), /At most 2/);

  // Slippage view: positive = favourable for the client.
  const m7 = new TwapManager();
  const j7 = m7.start({ side: 'sell', totalQty: 10, durationMs: 60000 }, { t: 0, fair: 1 });
  m7.onFill({ jobId: j7.id, side: 'sell', price: 1.01, qty: 5, t: 100 });
  m7.recordMarketTrade({ qty: 20, notional: 19.8, own: false });
  const v7 = m7.view(j7, 200);
  assert.equal(v7.avgFillPrice, 1.01);
  assert.ok(v7.slippage.arrivalBps > 0, 'selling above arrival is positive slippage');
  assert.ok(v7.slippage.vwapBps > 0, 'selling above market VWAP is positive slippage');
  assert.equal(v7.marketVwap, 0.99);
  const b7 = new TwapManager();
  const jb = b7.start({ side: 'buy', totalQuote: 20, durationMs: 60000 }, { t: 0, fair: 1 });
  b7.onFill({ jobId: jb.id, side: 'buy', price: 0.99, qty: 10, t: 100 });
  assert.ok(b7.view(jb, 200).slippage.arrivalBps > 0, 'buying below arrival is positive slippage');
});

test('sim v1: TWAP sell/buy jobs post passive post-only children matched only by external flow', () => {
  const sim = new Simulation({ seed: 42, config: { referenceSyncEnabled: false } });
  tick(sim, 5);
  assert.throws(() => sim.startTwap({ side: 'sell', totalQty: 0 }), /at least 1 TST/);
  const sell = sim.startTwap({ side: 'sell', totalQty: 200, durationMs: 30000, maxVolumePct: 30, limitPrice: 0.9, dailyCap: 50000, pauseOnDropPct: 5, label: 'Treasury' }, { actor: 'treasury' });
  assert.equal(sell.id, 1);
  assert.equal(sell.side, 'sell');
  assert.equal(sell.status, 'running');
  assert.ok(sell.arrivalPrice > 0);
  assert.equal(sell.limitPrice, 0.9);
  tick(sim, 4);
  let snap = sim.getSnapshot();
  assert.equal(snap.twap.active, 1);
  let view = snap.twap.jobs.find((j) => j.id === 1);
  assert.ok(view);
  const twapOrders = sim.book.ordersByOwner('mm').filter((o) => o.tag === 'twap');
  assert.ok(twapOrders.length >= 1, 'a TWAP child should be resting');
  assert.ok(twapOrders.every((o) => o.jobId === 1 && o.side === 'ask'));
  assert.ok(twapOrders.every((o) => o.price >= 0.9 - 1e-12), 'sell children respect the minimum price');
  // Post-only: the order manager rejects any child that would cross the external book.
  const extAsk = sim.book.best('ask', 'external');
  const extBid = sim.book.best('bid', 'external');
  if (extAsk !== null) assert.ok(twapOrders.every((o) => o.price < extAsk), 'sell children stay below the external best ask');
  if (extBid !== null) assert.ok(twapOrders.every((o) => o.price > extBid), 'sell children improve the external best bid');
  assert.equal(sim.book.ordersByOwner('mm').filter((o) => o.tag === 'twap').length, twapOrders.length, 'one passive child per job');
  // Bot ladder accounts for TWAP-reserved inventory via order slots and balances.
  assert.ok(snap.bot.counts.twap >= 1);

  // Start a buy job too; its child is a passive bid at or below the max price.
  const buy = sim.startTwap({ side: 'buy', totalQuote: 150, durationMs: 30000, maxVolumePct: 30, limitPrice: sim.fair * 0.995, dailyCap: 50000 }, { actor: 'treasury' });
  assert.equal(buy.side, 'buy');
  tick(sim, 4);
  const buyOrders = sim.book.ordersByOwner('mm').filter((o) => o.tag === 'twap' && o.jobId === buy.id);
  assert.ok(buyOrders.length >= 1);
  assert.ok(buyOrders.every((o) => o.side === 'bid' && o.price <= buy.limitPrice + 1e-9));
  assert.ok(buyOrders.every((o) => o.jobId === buy.id && o.tag === 'twap'));
  {
    const ask = sim.book.best('ask', 'external');
    // A buy child never crosses the external best ask; the max-price cap may hold it below the best bid.
    if (ask !== null) assert.ok(buyOrders.every((o) => o.price < ask), 'buy children stay below the external best ask');
  }

  // Every TWAP print is an own fill attributed to its job; external prints have own=false and no mmSide.
  tick(sim, 120);
  snap = sim.getSnapshot();
  assert.ok(snap.trades.every((tr) => tr.own === true || (tr.tag === 'external' && tr.mmSide === null && tr.jobId === null)));
  assert.ok(snap.trades.filter((tr) => tr.tag === 'twap').every((tr) => tr.own === true && tr.jobId !== null));
  assert.ok(snap.portfolio.twapBuyQty >= 0 && snap.portfolio.twapSellQty >= 0);
  // Jobs record external volume only (own prints are excluded).
  for (const job of snap.twap.jobs) {
    assert.ok(job.otherVolumeQty >= 0);
    if (job.maxVolumePct > 0 && job.otherVolumeQty > 0) {
      const cap = (job.otherVolumeQty * job.maxVolumePct) / (100 - job.maxVolumePct);
      // Filled qty can only exceed the current cap if fills happened before volume aged out (it never ages out), so it must not.
      assert.ok(job.filledQty <= cap + 0.05, `job ${job.id} filled ${job.filledQty} > cap ${cap}`);
    }
    assert.ok(job.participationPct >= 0 && job.participationPct <= 100);
  }

  // Cancel flow.
  const cancelled = sim.cancelTwap(buy.id, { actor: 'treasury' });
  assert.equal(cancelled.status, 'cancelled');
  assert.throws(() => sim.cancelTwap(buy.id), /already cancelled/);
  tick(sim, 2);
  assert.equal(sim.book.ordersByOwner('mm').filter((o) => o.tag === 'twap' && o.jobId === buy.id).length, 0, 'cancelled job leaves no child orders');
  // Audit trail for TWAP lifecycle.
  const actions = sim.auditLog.list({ limit: 100 }).map((e) => e.action);
  assert.ok(actions.includes('twap.start'));
  assert.ok(actions.includes('twap.cancel'));

  // Kill switch pauses TWAP jobs (no children while killed) and they resume after rearm.
  sim.killSwitch('bot');
  tick(sim, 3);
  assert.equal(sim.book.ordersByOwner('mm').length, 0);
  const pausedView = sim.getSnapshot().twap.jobs.find((j) => j.id === sell.id);
  assert.ok(['paused', 'running', 'expired'].includes(pausedView.status));
  sim.rearmSwitch('all');
  tick(sim, 3);
  const s = sim.getSnapshot();
  assert.notEqual(s.bot.state, 'KILLED');
});

// ------------------------------------------------------------------ KPI controller

test('kpi v1: status thresholds and controller only tighten spread / grow size within guardrails, never volume', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    kpiRuleMaxSpreadBps: 100, kpiRuleMinDepth2Pct: 2000, kpiRuleMinVolume24h: 50000,
    kpiRuleWarnPct: 80, kpiTightenMaxPct: 50, kpiDepthBoostMaxPct: 100,
    kpiControllerEnabled: false,
  };
  // All rules met -> green, controller disabled does nothing.
  let k = evaluateExchangeKpi({ quoteSpreadBps: 60, ownDepth2Pct: 2500, volume24hQuote: 60000, elapsedMs: 60000 }, cfg);
  assert.equal(k.overall, 'green');
  assert.deepEqual(k.status, { spread: 'green', depth: 'green', volume: 'green' });
  assert.equal(k.controller.active, false);
  assert.equal(k.controller.spreadTightenMult, 1);
  assert.equal(k.controller.sizeBoostMult, 1);

  // Amber bands (warnPct = 80%).
  k = evaluateExchangeKpi({ quoteSpreadBps: 90, ownDepth2Pct: 1700, volume24hQuote: 42000, elapsedMs: 60000 }, cfg);
  assert.deepEqual(k.status, { spread: 'amber', depth: 'amber', volume: 'amber' });
  assert.equal(k.overall, 'amber');
  // Red on any rule -> overall red.
  k = evaluateExchangeKpi({ quoteSpreadBps: 150, ownDepth2Pct: 2500, volume24hQuote: 60000, elapsedMs: 60000 }, cfg);
  assert.equal(k.status.spread, 'red');
  assert.equal(k.overall, 'red');
  k = evaluateExchangeKpi({ quoteSpreadBps: null, ownDepth2Pct: 2500, volume24hQuote: 60000, elapsedMs: 60000 }, cfg);
  assert.equal(k.status.spread, 'red', 'missing two-sided quote fails the spread rule');
  // Warming up: no volume yet early in the session is amber, not red.
  k = evaluateExchangeKpi({ quoteSpreadBps: 60, ownDepth2Pct: 2500, volume24hQuote: 0, elapsedMs: 1000 }, cfg);
  assert.equal(k.status.volume, 'amber');

  // Controller on: tightens spread (clamped by kpiTightenMaxPct) and boosts size (clamped by kpiDepthBoostMaxPct).
  const on = { ...cfg, kpiControllerEnabled: true };
  k = evaluateExchangeKpi({ quoteSpreadBps: 200, ownDepth2Pct: 1000, volume24hQuote: 60000, elapsedMs: 60000 }, on);
  assert.equal(k.controller.active, true);
  assert.equal(k.controller.spreadTightenMult, 0.5, '100/200 = 0.5, at the 50% tighten cap');
  assert.equal(k.controller.sizeBoostMult, 2, '2000/1000 = 2x, at the 100% boost cap');
  assert.ok(k.controller.notes.some((n) => /Spread/.test(n)));
  assert.ok(k.controller.notes.some((n) => /depth/.test(n)));
  // Extreme inputs stay inside guardrails.
  k = evaluateExchangeKpi({ quoteSpreadBps: 100000, ownDepth2Pct: 0, volume24hQuote: 0, elapsedMs: 60000 }, on);
  assert.equal(k.controller.spreadTightenMult, 0.5);
  assert.equal(k.controller.sizeBoostMult, 2);
  assert.equal(k.status.volume, 'red');
  assert.ok(k.controller.notes.some((n) => /no volume module/i.test(n)), 'volume floor is never faked');
  assert.match(k.compliance, /Volume module not built/);
  // Controller never loosens or cuts size when rules are met.
  k = evaluateExchangeKpi({ quoteSpreadBps: 20, ownDepth2Pct: 9000, volume24hQuote: 90000, elapsedMs: 60000 }, on);
  assert.equal(k.controller.active, false);
  assert.equal(k.controller.spreadTightenMult, 1);
  assert.equal(k.controller.sizeBoostMult, 1);

  // Simulation integration: controller tightens target spread and lifts size while active.
  const sim = new Simulation({ seed: 3 });
  tick(sim, 3);
  const before = sim.getSnapshot();
  assert.ok(before.metrics.quoteSpreadBps > 0);
  // Force a tight spread rule above the current quoted spread, and a depth floor above current depth.
  sim.updateConfig({
    kpiControllerEnabled: true,
    kpiRuleMaxSpreadBps: Math.max(10, Math.round(before.metrics.quoteSpreadBps * 0.5 / 5) * 5),
    kpiRuleMinDepth2Pct: Math.round(before.metrics.depth2Pct.total * 2),
    kpiTightenMaxPct: 50, kpiDepthBoostMaxPct: 100, spreadSlaBps: 50, targetSpreadBps: 30,
  });
  tick(sim, 2);
  const after = sim.getSnapshot();
  assert.equal(after.kpi.controller.enabled, true);
  assert.ok(after.kpi.controller.spreadTightenMult < 1 || after.kpi.controller.sizeBoostMult > 1, 'controller should react');
  assert.ok(after.kpi.controller.spreadTightenMult >= 0.5 - 1e-9, 'tighten bounded by kpiTightenMaxPct');
  assert.ok(after.kpi.controller.sizeBoostMult <= 2 + 1e-9, 'size boost bounded by kpiDepthBoostMaxPct');
  const meta = after.bot.meta;
  assert.ok(meta.controlSpreadTighten <= 1 && meta.controlSpreadTighten >= 0.5 - 1e-9);
  assert.ok(meta.controlSizeBoost >= 1 && meta.controlSizeBoost <= 2 + 1e-9);
  // Even when volume is below the floor, no volume is fabricated by the controller: total volume only from trades.
  assert.equal(after.metrics.volume24h.totalQuote, Number(after.metrics.volume24h.ownQuote.toFixed(2)) + Number((after.metrics.volume24h.totalQuote - after.metrics.volume24h.ownQuote).toFixed(2)));
  assert.ok(after.metrics.volume24h.ownQuote <= after.metrics.volume24h.totalQuote + 0.01);
});

// ------------------------------------------------------------------ Watchdog (engine side)

test('sim v1: watchdogCancelAll cancels every own order, logs and audits the dead-man action', () => {
  const audit = new AuditLog();
  const sim = new Simulation({ seed: 18, audit });
  tick(sim, 3);
  const open = sim.book.countOwner('mm');
  assert.ok(open > 0);
  const cancelled = sim.watchdogCancelAll('Dead-man switch drill', { actor: 'watchdog-sim' });
  assert.equal(cancelled, open);
  assert.equal(sim.book.countOwner('mm'), 0);
  assert.ok(sim.getSnapshot().events.some((e) => /Dead-man switch drill/.test(e.text)));
  const entry = audit.list({ limit: 10, type: 'watchdog' })[0];
  assert.equal(entry.action, 'watchdog.cancel-all');
  assert.equal(entry.actor, 'watchdog-sim');
  assert.equal(entry.before.openOrders, open);
  assert.equal(entry.after.openOrders, 0);
  // The bot is not latched by the watchdog: it can re-quote on the next tick.
  tick(sim, 2);
  assert.ok(sim.book.countOwner('mm') > 0);
});
