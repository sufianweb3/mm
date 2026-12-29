import test from 'node:test';
import assert from 'node:assert/strict';

import { OrderBook } from '../src/engine/orderbook.js';
import { Portfolio } from '../src/engine/portfolio.js';
import { RiskEngine, windowReturnBps } from '../src/engine/risk.js';
import { buildDesiredOrders } from '../src/engine/strategy.js';
import { Simulation } from '../src/engine/simulation.js';
import { DEFAULT_CONFIG } from '../src/engine/config.js';
import { roundPrice as rp } from '../src/engine/utils.js';
import { SCENARIOS, STRESS_SCENARIOS, getScenario, sampleScenario } from '../src/shared/scenarios.js';

const approx = (a, b, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${a} ≈ ${b} (±${eps})`);
const run = (sim, ms) => { for (let t = 0; t < ms; t += sim.tickMs) sim.step(); };

// ------------------------------------------------------------------ Order book

test('order book: price-time priority, partial fills, cancels', () => {
  const book = new OrderBook();
  const a = book.add({ owner: 'external', side: 'ask', price: 1.02, qty: 10 });
  const b = book.add({ owner: 'external', side: 'ask', price: 1.01, qty: 10 });
  const c = book.add({ owner: 'mm', side: 'ask', price: 1.01, qty: 10, tag: 'base' });
  const bid = book.add({ owner: 'mm', side: 'bid', price: 0.99, qty: 20, tag: 'base' });
  assert.ok(a && b && c && bid);

  const seen = [];
  const res = book.matchMarket('buy', 25, 100, (f) => seen.push([f.makerId, f.price, f.qty]));
  assert.equal(res.filled, 25);
  assert.deepEqual(seen, [[b.id, 1.01, 10], [c.id, 1.01, 10], [a.id, 1.02, 5]]);
  approx(res.notional, 10 * 1.01 + 10 * 1.01 + 5 * 1.02);
  assert.equal(book.get(a.id).remaining, 5);
  assert.equal(book.get(b.id), null);
  assert.equal(book.get(c.id), null);
  assert.equal(book.best('ask'), 1.02);
  assert.equal(book.best('bid'), 0.99);
  assert.equal(book.best('bid', 'mm'), 0.99);
  assert.equal(book.best('ask', 'mm'), null);

  // Sell hits the bid.
  const res2 = book.matchMarket('sell', 5, 200);
  assert.equal(res2.filled, 5);
  approx(res2.vwap, 0.99);
  assert.equal(book.get(bid.id).remaining, 15);
  assert.equal(book.cancel(bid.id), true);
  assert.equal(book.countOwner('mm'), 0);
  assert.equal(book.cancelOwner('external'), 1);
  assert.equal(book.orders.size, 0);
});

test('order book: level aggregation and external coverage query', () => {
  const book = new OrderBook();
  book.add({ owner: 'external', side: 'bid', price: 0.995, qty: 30 });
  book.add({ owner: 'mm', side: 'bid', price: 0.995, qty: 20, tag: 'base' });
  book.add({ owner: 'mm', side: 'bid', price: 0.990, qty: 15, tag: 'cleanup' });
  book.add({ owner: 'mm', side: 'bid', price: 0.980, qty: 15, tag: 'cleanup' });
  book.add({ owner: 'external', side: 'ask', price: 1.005, qty: 10 });

  const bids = book.levels('bid');
  assert.deepEqual(bids.map((l) => l.price), [0.995, 0.99, 0.98]);
  assert.deepEqual([bids[0].qty, bids[0].external, bids[0].mm, bids[0].base, bids[0].cleanup], [50, 30, 20, 20, 0]);
  assert.deepEqual([bids[1].mm, bids[1].cleanup], [15, 15]);
  assert.equal(book.externalQtyNear('bid', 0.996, 15) > 0, true);
  assert.equal(book.externalQtyNear('bid', 0.980, 15), 0);
  assert.equal(book.externalQtyNear('ask', 1.005, 10), 10);
});

// ------------------------------------------------------------------ Portfolio / ledger

test('portfolio: average-cost ledger keeps PnL attribution and equity in sync', () => {
  const p = new Portfolio({ base: 10000, quote: 10000, price: 1, feeBps: 2 });
  const m0 = p.mark(1);
  assert.equal(m0.equity, 20000);
  assert.equal(m0.totalPnl, 0);
  assert.equal(m0.inventoryRatioPct, 50);

  p.applyFill({ side: 'buy', price: 0.99, qty: 100, fair: 1.0, tag: 'base' });
  p.applyFill({ side: 'sell', price: 1.02, qty: 80, fair: 1.0, tag: 'cleanup' });
  p.applyFill({ side: 'sell', price: 1.03, qty: 50, fair: 1.03, tag: 'base' });

  const m = p.mark(1.01);
  approx(m.totalPnl, m.equity - m.initialEquity, 1e-8);
  approx(m.totalPnl, m.realizedPnl + m.unrealizedPnl, 1e-8);
  approx(m.base, 10000 + 100 - 80 - 50, 1e-8);
  assert.equal(m.fillCount, 3);
  assert.equal(m.baseFillCount, 2);
  assert.equal(m.cleanupFillCount, 1);
  assert.ok(m.feesPaid > 0);
  assert.ok(m.edgeVsFair > 0);
});

test('portfolio: fees make a flat round trip slightly negative', () => {
  const p = new Portfolio({ base: 0, quote: 1000, price: 1, feeBps: 10 });
  p.applyFill({ side: 'buy', price: 1, qty: 100, fair: 1 });
  p.applyFill({ side: 'sell', price: 1, qty: 100, fair: 1 });
  const m = p.mark(1);
  approx(m.base, 0, 1e-9);
  approx(m.realizedPnl, -0.2, 1e-9); // 0.10 fee on each 100 USDT trade
  approx(m.unrealizedPnl, 0, 1e-9);
  approx(m.totalPnl, m.equity - m.initialEquity, 1e-9);
  approx(m.equity, 999.8, 1e-9);
});

// ------------------------------------------------------------------ Scenarios

test('scenario catalog and sampling are well-formed', () => {
  assert.equal(SCENARIOS.length, 7);
  assert.equal(STRESS_SCENARIOS.length, 6);
  assert.equal(getScenario('natural').durationMs, 0);
  for (const def of STRESS_SCENARIOS) {
    assert.ok(def.durationMs >= 5000, `${def.id} duration`);
    assert.equal(def.keyframes[0].t, 0);
    assert.equal(def.keyframes.at(-1).t, 1);
    for (let i = 1; i < def.keyframes.length; i++) assert.ok(def.keyframes[i].t > def.keyframes[i - 1].t);
    for (const p of [0, 0.1, 0.5, 0.9, 1]) {
      const s = sampleScenario(def, p);
      for (const key of ['priceBps', 'liq', 'flow', 'flowMult', 'spreadMult', 'volMult']) {
        assert.ok(Number.isFinite(s[key]), `${def.id}.${key}`);
      }
      assert.ok(s.liq >= 0 && s.liq <= 1);
      assert.ok(s.flow >= -1 && s.flow <= 1);
    }
  }
  approx(sampleScenario(getScenario('pump'), 0.32).priceBps, 900, 1e-9);
  assert.ok(sampleScenario(getScenario('flash_crash'), 0.25).priceBps < -2500);
  assert.ok(sampleScenario(getScenario('flash_crash'), 0.25).liq <= 0.11);
});

// ------------------------------------------------------------------ Strategy helpers

function strategyFixture(overrides = {}, riskOverrides = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...overrides };
  const book = new OrderBook();
  const portfolio = new Portfolio({ base: 10000, quote: 10000, price: 1, feeBps: cfg.feeBps });
  const risk = {
    state: 'ACTIVE',
    inventory: { ratioPct: 50, blockBids: false, blockAsks: false, ...(riskOverrides.inventory || {}) },
    ...riskOverrides,
  };
  if (riskOverrides.inventory) risk.inventory = { ratioPct: 50, blockBids: false, blockAsks: false, ...riskOverrides.inventory };
  return { cfg, book, portfolio, risk };
}

test('strategy: symmetric base ladder without cleanup', () => {
  const { cfg, book, portfolio, risk } = strategyFixture({ cleanupEnabled: false });
  const { orders, meta } = buildDesiredOrders({ config: cfg, fair: 1, book, portfolio, risk, t: 0 });
  assert.equal(orders.length, cfg.levels * 2);
  assert.equal(orders.filter((o) => o.tag === 'cleanup').length, 0);
  assert.equal(meta.gapsFilled, 0);
  const bids = orders.filter((o) => o.side === 'bid').map((o) => o.price);
  const asks = orders.filter((o) => o.side === 'ask').map((o) => o.price);
  assert.deepEqual(bids, [0.9985, 0.9965, 0.9945, 0.9925]);
  assert.deepEqual(asks, [1.0015, 1.0035, 1.0055, 1.0075]);
  assert.ok(orders.every((o) => o.qty === 90));
});

test('strategy: chart cleanup fills a half-step gap mesh only into empty book bands', () => {
  // No external liquidity: cleanup covers every non-base mesh point in the cleanup range.
  const f = strategyFixture();
  const full = buildDesiredOrders({ config: f.cfg, fair: 1, book: f.book, portfolio: f.portfolio, risk: f.risk, t: 0 });
  assert.equal(f.cfg.cleanupRangeBps, 240);
  assert.equal(f.cfg.levelSpacingBps, 20);
  // Mesh offsets (bps): 15, 25, 35, ... 235; base owns 15, 35, 55, 75 -> 19 gap slots per side.
  assert.equal(full.meta.maxCleanupLevels, 19);
  assert.equal(full.orders.filter((o) => o.tag === 'base').length, 8);
  assert.equal(full.orders.filter((o) => o.tag === 'cleanup').length, 38);
  assert.equal(full.meta.gapsFilled, 38);
  const askGrid = full.orders.filter((o) => o.side === 'ask' && o.tag === 'cleanup').map((o) => o.price);
  assert.deepEqual(askGrid, [
    1.0025, 1.0045, 1.0065, 1.0085, 1.0095, 1.0105, 1.0115, 1.0125, 1.0135, 1.0145,
    1.0155, 1.0165, 1.0175, 1.0185, 1.0195, 1.0205, 1.0215, 1.0225, 1.0235,
  ]);
  // Base and cleanup never collide, and no cleanup order sits tighter than the base touch.
  const baseAsks = new Set(full.orders.filter((o) => o.side === 'ask' && o.tag === 'base').map((o) => o.price));
  assert.ok(askGrid.every((p) => !baseAsks.has(p)));
  assert.ok(Math.min(...askGrid) > Math.min(...baseAsks));

  // Add external depth near three mesh bands: those cleanup orders disappear, others remain.
  const f2 = strategyFixture();
  for (const [side, distBps] of [['ask', 95], ['bid', 115], ['ask', 115]]) {
    const price = rp(side === 'bid' ? 1 - distBps / 10000 : 1 + distBps / 10000);
    f2.book.add({ owner: 'external', side, price, qty: 25 });
  }
  const partial = buildDesiredOrders({ config: f2.cfg, fair: 1, book: f2.book, portfolio: f2.portfolio, risk: f2.risk, t: 0 });
  assert.equal(partial.orders.filter((o) => o.tag === 'cleanup').length, 38 - 3);
  assert.equal(partial.orders.filter((o) => o.tag === 'base').length, 8);
  const askCleanup = partial.orders.filter((o) => o.side === 'ask' && o.tag === 'cleanup').map((o) => o.price);
  assert.ok(!askCleanup.includes(1.0095) && askCleanup.includes(1.0105));
  const bidCleanup = partial.orders.filter((o) => o.side === 'bid' && o.tag === 'cleanup').map((o) => o.price);
  assert.ok(!bidCleanup.includes(0.9885) && bidCleanup.includes(0.9875));

  // External depth on a base level must not remove the base order.
  const f4 = strategyFixture();
  f4.book.add({ owner: 'external', side: 'ask', price: 1.0015, qty: 25 });
  const withExtAtBase = buildDesiredOrders({ config: f4.cfg, fair: 1, book: f4.book, portfolio: f4.portfolio, risk: f4.risk, t: 0 });
  assert.equal(withExtAtBase.orders.filter((o) => o.tag === 'base' && o.side === 'ask').length, 4);

  // Disabled cleanup leaves only base orders even with gaps.
  const f3 = strategyFixture({ cleanupEnabled: false });
  const off = buildDesiredOrders({ config: f3.cfg, fair: 1, book: f3.book, portfolio: f3.portfolio, risk: f3.risk, t: 0 });
  assert.equal(off.orders.filter((o) => o.tag === 'cleanup').length, 0);
});

test('strategy: widened state suspends cleanup, widens spread and cuts size', () => {
  const f = strategyFixture();
  f.risk.state = 'WIDENED';
  const { orders, meta } = buildDesiredOrders({ config: f.cfg, fair: 1, book: f.book, portfolio: f.portfolio, risk: f.risk, t: 0 });
  assert.equal(orders.length, 8);
  assert.equal(orders.filter((o) => o.tag === 'cleanup').length, 0);
  assert.equal(meta.cleanupSuspended, true);
  assert.equal(meta.halfSpreadBps, 37.5);
  assert.equal(orders.find((o) => o.side === 'bid').price, 0.9963);
  assert.equal(orders.find((o) => o.side === 'ask').price, 1.0037);
  assert.equal(orders.find((o) => o.side === 'bid').qty, 45);
  assert.equal(orders.find((o) => o.side === 'ask').qty, 45);
});

test('strategy: non-quoting states emit no orders', () => {
  for (const state of ['HALTED', 'PAUSED', 'KILLED']) {
    const f = strategyFixture();
    f.risk.state = state;
    const { orders, meta } = buildDesiredOrders({ config: f.cfg, fair: 1, book: f.book, portfolio: f.portfolio, risk: f.risk, t: 0 });
    assert.equal(orders.length, 0, state);
    assert.equal(meta.quoting, false, state);
  }
});

test('strategy: inventory skew lowers quotes when long and blocks the worsening side', () => {
  const flat = strategyFixture();
  const a = buildDesiredOrders({ config: flat.cfg, fair: 1, book: flat.book, portfolio: flat.portfolio, risk: flat.risk, t: 0 });
  const fLong = strategyFixture({}, { inventory: { ratioPct: 70, skewFrac: 0.8 } });
  const b = buildDesiredOrders({ config: fLong.cfg, fair: 1, book: fLong.book, portfolio: fLong.portfolio, risk: fLong.risk, t: 0 });
  const baseA = a.orders.filter((o) => o.tag === 'base');
  const baseB = b.orders.filter((o) => o.tag === 'base');
  const bidA = baseA.find((o) => o.side === 'bid');
  const bidB = baseB.find((o) => o.side === 'bid');
  const askA = baseA.find((o) => o.side === 'ask');
  const askB = baseB.find((o) => o.side === 'ask');
  assert.ok(bidB.price < bidA.price);
  assert.ok(askB.price < askA.price);
  assert.ok(b.meta.skewBps > 0);
  assert.ok(bidB.qty < bidA.qty);
  assert.ok(askB.qty > askA.qty);

  // Flat inventory skews when short (quotes rise, bids become larger).
  const fShort = strategyFixture({}, { inventory: { ratioPct: 30, skewFrac: -0.8 } });
  const c = buildDesiredOrders({ config: fShort.cfg, fair: 1, book: fShort.book, portfolio: fShort.portfolio, risk: fShort.risk, t: 0 });
  const bidC = c.orders.filter((o) => o.tag === 'base').find((o) => o.side === 'bid');
  assert.ok(bidC.price > bidA.price);
  assert.ok(bidC.qty > bidA.qty);

  // Guard blocks bids when overweight, asks when underweight.
  const fBlockBid = strategyFixture({}, { inventory: { ratioPct: 75, blockBids: true } });
  const bb = buildDesiredOrders({ config: fBlockBid.cfg, fair: 1, book: fBlockBid.book, portfolio: fBlockBid.portfolio, risk: fBlockBid.risk, t: 0 });
  assert.equal(bb.orders.some((o) => o.side === 'bid'), false);
  assert.ok(bb.orders.some((o) => o.side === 'ask'));
  const fBlockAsk = strategyFixture({}, { inventory: { ratioPct: 25, blockAsks: true } });
  const ba = buildDesiredOrders({ config: fBlockAsk.cfg, fair: 1, book: fBlockAsk.book, portfolio: fBlockAsk.portfolio, risk: fBlockAsk.risk, t: 0 });
  assert.equal(ba.orders.some((o) => o.side === 'ask'), false);
  assert.ok(ba.orders.some((o) => o.side === 'bid'));
});

test('strategy: sizes are clipped to balances and max open orders', () => {
  const f = strategyFixture({ orderSize: 500, cleanupSize: 500 });
  f.portfolio.base = 40;
  f.portfolio.quote = 100;
  const { orders } = buildDesiredOrders({ config: f.cfg, fair: 1, book: f.book, portfolio: f.portfolio, risk: f.risk, t: 0 });
  const askQty = orders.filter((o) => o.side === 'ask').reduce((s, o) => s + o.qty, 0);
  const bidCost = orders.filter((o) => o.side === 'bid').reduce((s, o) => s + o.qty * o.price * (1 + f.cfg.feeBps / 10000), 0);
  approx(askQty, 40, 1e-9);
  assert.ok(bidCost <= 100 + 1e-9, `bid cost ${bidCost} exceeds quote`);
  assert.ok(orders.every((o) => o.qty > 0));

  const capped = strategyFixture({ levels: 8, levelSpacingBps: 5, cleanupRangeBps: 800, cleanupSize: 10 });
  const res = buildDesiredOrders({ config: capped.cfg, fair: 1, book: capped.book, portfolio: capped.portfolio, risk: capped.risk, t: 0 });
  assert.ok(res.orders.length <= capped.cfg.maxOpenOrders);
  assert.equal(res.orders.length, 48);
});

// ------------------------------------------------------------------ Risk engine

test('risk: window return and volatility breaker lifecycle', () => {
  const history = [{ t: 0, price: 1 }, { t: 1000, price: 1.01 }, { t: 2000, price: 1.02 }];
  approx(windowReturnBps(history, 2000, 1000, 1.02), ((1.02 - 1.01) / 1.01) * 10000, 1e-6);
  assert.equal(windowReturnBps(history, 100, 2000, 1.0), 0);

  const cfg = { ...DEFAULT_CONFIG };
  const risk = new RiskEngine(cfg);
  const mark = (ratioPct) => ({ inventoryRatioPct: ratioPct });
  const hist = [{ t: 1000, price: 1.0 }];

  let r = risk.update({ t: 3000, fair: 1.03, history: hist, mark: mark(50) });
  assert.equal(r.status.state, 'WIDENED');
  assert.equal(r.status.breaker.active, true);
  assert.ok(r.messages.some((m) => m.text.includes('Volatility breaker tripped')));
  assert.equal(r.status.breaker.until, 8000);

  // Move persists at t=5000: the 2s window still shows +300 bps, so cooldown extends rather than expiring at 8000.
  r = risk.update({ t: 5000, fair: 1.031, history: [{ t: 1000, price: 1.0 }], mark: mark(50) });
  assert.equal(r.status.breaker.active, true);
  assert.equal(r.status.breaker.until, 10000);

  // Calm after 10000 -> breaker expires and logs the clear.
  r = risk.update({ t: 10000, fair: 1.031, history: [{ t: 8000, price: 1.03 }, { t: 9500, price: 1.031 }], mark: mark(50) });
  assert.equal(r.status.breaker.active, false);
  assert.equal(r.status.state, 'ACTIVE');
  assert.ok(r.messages.some((m) => m.text.includes('breaker cleared')));

  // Pause action halts instead of widening.
  const riskPause = new RiskEngine({ ...cfg, breakerAction: 'pause' });
  const rp = riskPause.update({ t: 3000, fair: 1.03, history: hist, mark: mark(50) });
  assert.equal(rp.status.state, 'HALTED');
  assert.ok(rp.messages.some((m) => m.text.includes('HALTED')));
});

test('risk: price band, inventory blocks, kill/pause precedence and rearm', () => {
  const cfg = { ...DEFAULT_CONFIG };
  const risk = new RiskEngine(cfg);
  const hist = [];
  const mark = (ratioPct) => ({ inventoryRatioPct: ratioPct });

  let r = risk.update({ t: 100, fair: 1.25, history: hist, mark: mark(50) });
  assert.equal(r.status.state, 'HALTED');
  assert.equal(r.status.band.outside, true);
  assert.ok(r.messages.some((m) => m.text.includes('Price band breached')));

  r = risk.update({ t: 200, fair: 1.10, history: hist, mark: mark(50) });
  assert.equal(r.status.state, 'ACTIVE');
  assert.equal(r.status.band.outside, false);
  assert.ok(r.messages.some((m) => m.text.includes('returned inside band')));

  // Inventory blocks.
  r = risk.update({ t: 300, fair: 1.0, history: hist, mark: mark(76) });
  assert.equal(r.status.inventory.blockBids, true);
  assert.equal(r.status.inventory.blockAsks, false);
  assert.equal(r.status.state, 'ACTIVE');
  assert.ok(r.messages.some((m) => m.text.includes('bids paused')));
  r = risk.update({ t: 400, fair: 1.0, history: hist, mark: mark(50) });
  assert.equal(r.status.inventory.blockBids, false);
  r = risk.update({ t: 500, fair: 1.0, history: hist, mark: mark(24.5) });
  assert.equal(r.status.inventory.blockAsks, true);
  assert.ok(r.messages.some((m) => m.text.includes('asks paused')));
  r = risk.update({ t: 600, fair: 1.0, history: hist, mark: mark(50) });
  assert.equal(r.status.inventory.blockAsks, false);

  // Pause and kill latch precedence.
  risk.pause(true);
  r = risk.update({ t: 700, fair: 1.0, history: hist, mark: mark(50) });
  assert.equal(r.status.state, 'PAUSED');
  risk.kill();
  r = risk.update({ t: 800, fair: 1.0, history: hist, mark: mark(50) });
  assert.equal(r.status.state, 'KILLED');
  risk.pause(false); // ignored while locked
  assert.equal(risk.locked, true);
  assert.equal(risk.userPaused, false);
  risk.rearm();
  r = risk.update({ t: 900, fair: 1.0, history: hist, mark: mark(50) });
  assert.equal(r.status.state, 'ACTIVE');
});

// ------------------------------------------------------------------ Simulation integration

test('simulation: first tick quotes a base ladder plus cleanup and samples KPIs', () => {
  const sim = new Simulation({ seed: 42 });
  sim.step();
  const s = sim.getSnapshot();
  assert.equal(s.bot.state, 'ACTIVE');
  assert.equal(s.bot.meta.quoting, true);
  assert.equal(s.bot.counts.base, 8);
  assert.ok(s.bot.counts.cleanup > 0);
  assert.equal(s.metrics.samples, 1);
  assert.ok(s.book.bids.length > 0 && s.book.asks.length > 0);
  assert.ok(s.candles.length >= 1);
  assert.equal(s.portfolio.initialEquity, 20000);
  approx(s.portfolio.totalPnl, s.portfolio.equity - s.portfolio.initialEquity, 0.02);
  assert.ok(s.portfolio.equity > 19000 && s.portfolio.equity <= 20000);
});

test('simulation: natural market stays solvent and PnL reconciles every tick', () => {
  const sim = new Simulation({ seed: 1234 });
  run(sim, 30000);
  const s = sim.getSnapshot();
  assert.ok(s.portfolio.base >= 0 && s.portfolio.quote >= 0);
  approx(s.portfolio.totalPnl, s.portfolio.realizedPnl + s.portfolio.unrealizedPnl, 0.02);
  approx(s.portfolio.totalPnl, s.portfolio.equity - s.portfolio.initialEquity, 0.02);
  assert.ok(s.metrics.samples === 300);
  assert.ok(s.metrics.quoteUptimePct > 0);
  assert.ok(s.metrics.totalTrades > 0);
  assert.ok(s.scenario.active === false);
  assert.ok(s.equityCurve.length > 10);
  // Account free balances always cover resting orders on their side.
  const feeMult = 1 + sim.config.feeBps / 10000;
  const mm = sim.book.ordersByOwner('mm');
  const bidCost = mm.filter((o) => o.side === 'bid').reduce((a, o) => a + o.remaining * o.price * feeMult, 0);
  const askQty = mm.filter((o) => o.side === 'ask').reduce((a, o) => a + o.remaining, 0);
  assert.ok(bidCost <= sim.portfolio.quote + 1e-6);
  assert.ok(askQty <= sim.portfolio.base + 1e-6);
});

test('simulation: natural sweeps fill cleanup gap orders alongside base quotes', () => {
  const sim = new Simulation({ seed: 5 });
  run(sim, 120000);
  const s = sim.getSnapshot();
  assert.ok(s.portfolio.baseFillCount > 0, 'base ladder should trade in natural flow');
  assert.ok(s.portfolio.cleanupFillCount > 0, 'external sweeps should reach cleanup gap orders');
  assert.equal(s.portfolio.fillCount, s.portfolio.baseFillCount + s.portfolio.cleanupFillCount);
  approx(s.portfolio.totalPnl, s.portfolio.realizedPnl + s.portfolio.unrealizedPnl, 0.02);
  assert.ok(s.portfolio.base >= 0 && s.portfolio.quote >= 0);
  // Cleanup remains liquidity provision: gap orders are still resting after filling.
  assert.ok(s.book.bids.some((l) => l.cleanup > 0) || s.book.asks.some((l) => l.cleanup > 0));
  assert.ok(s.metrics.fills.cleanup > 0);
  assert.ok(s.events.some((e) => e.type === 'fill' && /^Cleanup /.test(e.text)), 'cleanup fills are journalled');
});

test('simulation: pump trips the breaker, suspends cleanup and ends materially higher', () => {
  const sim = new Simulation({ seed: 7 });
  run(sim, 1500);
  sim.startScenario('pump', { intensity: 1 });
  let sawWidened = false;
  let sawCleanupSuspended = false;
  let minBase = Infinity;
  let minQuote = Infinity;
  for (let i = 0; i < 190; i++) {
    sim.step();
    const s = sim.getSnapshot();
    if (s.bot.state === 'WIDENED') sawWidened = true;
    if (s.bot.meta.cleanupSuspended) sawCleanupSuspended = true;
    minBase = Math.min(minBase, s.portfolio.base);
    minQuote = Math.min(minQuote, s.portfolio.quote);
    if (!s.scenario.active && i > 150) break;
  }
  const s = sim.getSnapshot();
  assert.ok(sawWidened, 'should observe WIDENED state during pump');
  assert.ok(sawCleanupSuspended, 'cleanup must be suspended while widened');
  assert.ok(s.risk.breaker.trips >= 1);
  assert.ok(s.events.some((e) => e.text.includes('Scenario complete: Pump')));
  assert.equal(s.scenario.active, false);
  const change = (s.market.fair - 1) * 100;
  assert.ok(change > 7 && change < 11, `pump end change ${change}%`);
  assert.ok(minBase >= 0 && minQuote >= 0);
  assert.ok(s.portfolio.fillCount > 0);
  assert.ok(s.portfolio.cleanupFillCount >= 0);
});

test('simulation: dump and both spikes behave directionally; spikes mean-revert', () => {
  // Dump
  const dump = new Simulation({ seed: 11 });
  dump.startScenario('dump', { intensity: 1 });
  let dumpLow = Infinity;
  for (let i = 0; i < 170; i++) { dump.step(); dumpLow = Math.min(dumpLow, dump.fair); if (!dump.scenario) break; }
  assert.ok(dumpLow < 0.895, `dump low ${dumpLow}`);
  assert.ok(dump.fair < 0.925 && dump.fair > 0.885, `dump end ${dump.fair}`);
  assert.ok(dump.riskStatus.breaker.trips >= 1);

  // Spike up: peak >= +7%, final within ~1.5% of start.
  const up = new Simulation({ seed: 12 });
  run(up, 1000);
  const startUp = up.fair;
  up.startScenario('spike_up', { intensity: 1 });
  let peakUp = 0;
  let sawBreaker = false;
  for (let i = 0; i < 100; i++) { up.step(); peakUp = Math.max(peakUp, up.fair); if (up.riskStatus.breaker.active) sawBreaker = true; if (!up.scenario && i > 20) break; }
  assert.ok(sawBreaker, 'spike up should trip breaker');
  assert.ok((peakUp / startUp - 1) * 100 > 7, `spike up peak ${(peakUp / startUp - 1) * 100}%`);
  assert.ok(Math.abs(up.fair / startUp - 1) * 100 < 1.5, `spike up should revert, final ${(up.fair / startUp - 1) * 100}%`);
  assert.ok(up.book.countOwner('mm') > 0);

  // Spike down: trough <= -7%, final within ~1.5% of start.
  const down = new Simulation({ seed: 13 });
  run(down, 1000);
  const startDown = down.fair;
  down.startScenario('spike_down', { intensity: 1 });
  let troughDown = Infinity;
  for (let i = 0; i < 100; i++) { down.step(); troughDown = Math.min(troughDown, down.fair); if (!down.scenario && i > 20) break; }
  assert.ok((troughDown / startDown - 1) * 100 < -7, `spike down trough ${(troughDown / startDown - 1) * 100}%`);
  assert.ok(Math.abs(down.fair / startDown - 1) * 100 < 1.5, `spike down should revert, final ${(down.fair / startDown - 1) * 100}%`);
});

test('simulation: flash crash breaches the price band, halts and later resumes', () => {
  const sim = new Simulation({ seed: 21 });
  run(sim, 500);
  sim.startScenario('flash_crash', { intensity: 1 });
  let sawHalt = false;
  let zeroOrdersWhileHalted = true;
  let sawResumeAfterHalt = false;
  let leftHalt = false;
  let sawBreachEvent = false;
  for (let i = 0; i < 260; i++) {
    sim.step();
    const s = sim.getSnapshot();
    if (s.bot.state === 'HALTED') {
      sawHalt = true;
      if (s.book.bids.some((b) => b.mm > 0) || s.book.asks.some((a) => a.mm > 0)) zeroOrdersWhileHalted = false;
    } else if (sawHalt) {
      leftHalt = true;
      if (s.bot.state === 'ACTIVE' || s.bot.state === 'WIDENED') sawResumeAfterHalt = true;
    }
    if (s.events.some((e) => e.text.includes('Price band breached'))) sawBreachEvent = true;
    if (!s.scenario.active && i > 205) break;
  }
  const s = sim.getSnapshot();
  assert.ok(sawBreachEvent, 'band breach event');
  assert.ok(sawHalt, 'HALTED state during flash crash');
  assert.ok(zeroOrdersWhileHalted, 'no MM orders should rest while halted');
  assert.ok(leftHalt && sawResumeAfterHalt, `should resume quoting after recovery, final state ${s.bot.state}`);
  assert.ok(s.risk.breaker.trips >= 1);
  assert.ok(s.portfolio.base >= 0 && s.portfolio.quote >= 0);
});

test('simulation: whipsaw at high intensity survives with trips and cleanup suspension', () => {
  const sim = new Simulation({ seed: 31 });
  sim.startScenario('whipsaw', { intensity: 1.5 });
  let swungUp = false;
  let swungDown = false;
  let sawSuspended = false;
  let activeTicks = 0;
  const startFair = sim.fair;
  for (let i = 0; i < 240; i++) {
    sim.step();
    const s = sim.getSnapshot();
    if (s.market.fair > startFair * 1.04) swungUp = true;
    if (s.market.fair < startFair * 0.94) swungDown = true;
    if (s.bot.meta.cleanupSuspended) sawSuspended = true;
    if (s.risk.breaker.active) activeTicks++;
    if (!s.scenario.active && i > 185) break;
  }
  const s = sim.getSnapshot();
  assert.ok(swungUp && swungDown, 'whipsaw must swing both ways');
  assert.ok(sawSuspended);
  assert.ok(s.risk.breaker.trips >= 1);
  assert.ok(activeTicks > 100, `breaker should stay engaged through most of the whipsaw (${activeTicks} ticks)`);
  assert.ok(s.portfolio.base >= 0 && s.portfolio.quote >= 0);
  approx(s.portfolio.totalPnl, s.portfolio.realizedPnl + s.portfolio.unrealizedPnl, 0.02);
});

test('simulation: pause and kill cancel all quotes; kill latches until rearm', () => {
  const sim = new Simulation({ seed: 5 });
  run(sim, 2000);
  assert.ok(sim.book.countOwner('mm') > 0);

  sim.setBotPaused(true);
  let s = sim.getSnapshot();
  assert.equal(s.bot.state, 'PAUSED');
  assert.equal(sim.book.countOwner('mm'), 0);
  run(sim, 1000);
  s = sim.getSnapshot();
  assert.equal(s.bot.counts.open, 0);
  sim.setBotPaused(false);
  run(sim, 200);
  s = sim.getSnapshot();
  assert.equal(s.bot.state, 'ACTIVE');
  assert.ok(s.bot.counts.open > 0);

  sim.killBot();
  s = sim.getSnapshot();
  assert.equal(s.bot.state, 'KILLED');
  assert.equal(sim.book.countOwner('mm'), 0);
  sim.setBotPaused(false); // must not clear the kill latch
  run(sim, 1500);
  s = sim.getSnapshot();
  assert.equal(s.bot.state, 'KILLED');
  assert.equal(sim.book.countOwner('mm'), 0);
  const samplesBefore = s.metrics.samples;
  assert.ok(samplesBefore > 30);
  assert.equal(s.metrics.quoteUptimePct < 100, true);

  sim.rearmBot();
  run(sim, 200);
  s = sim.getSnapshot();
  assert.equal(s.bot.state, 'ACTIVE');
  assert.ok(s.bot.counts.open > 0);
});

test('simulation: config changes apply live, sanitize bad input and cancel cleanup when disabled', () => {
  const sim = new Simulation({ seed: 5 });
  run(sim, 500);
  const changed = sim.updateConfig({ cleanupEnabled: false, targetSpreadBps: 48, levels: 3, orderSize: 50, evilKey: 1, levels2: 3 });
  assert.deepEqual(changed.sort(), ['cleanupEnabled', 'levels', 'orderSize', 'targetSpreadBps'].sort());
  assert.equal(sim.updateConfig({ targetSpreadBps: 'nonsense' }).length, 0);
  run(sim, 200);
  let s = sim.getSnapshot();
  assert.equal(s.bot.meta.cleanupEnabled, false);
  assert.equal(s.bot.counts.base, 6);
  assert.equal(s.bot.counts.cleanup, 0);
  assert.equal(s.bot.params.levels, 3);
  assert.ok(s.metrics.quoteSpreadBps <= 48.01 && s.metrics.quoteSpreadBps > 40);

  // Clamping & SLA coherence.
  sim.updateConfig({ targetSpreadBps: 9999, spreadSlaBps: 10 });
  assert.equal(sim.config.targetSpreadBps, 500);
  assert.equal(sim.config.spreadSlaBps, 500);

  // Re-enable cleanup.
  sim.updateConfig({ cleanupEnabled: true, targetSpreadBps: 30, levels: 4, orderSize: 90 });
  run(sim, 200);
  s = sim.getSnapshot();
  assert.ok(s.bot.counts.cleanup > 0);
});

test('simulation: deterministic for a fixed seed and action script', () => {
  const script = (sim) => {
    run(sim, 1200);
    sim.startScenario('pump', { intensity: 1.2 });
    run(sim, 5000);
    sim.updateConfig({ targetSpreadBps: 44 });
    run(sim, 5000);
    sim.startScenario('spike_down', { intensity: 0.8 });
    run(sim, 4000);
    const s = sim.getSnapshot();
    return JSON.stringify({
      fair: s.market.fair, bot: s.bot.state, counts: s.bot.counts, portfolio: s.portfolio,
      metrics: s.metrics, trades: s.trades.length, fills: s.fills.length, events: s.events.map((e) => e.text),
      bids: s.book.bids, asks: s.book.asks, candles: s.candles.slice(-5),
    });
  };
  const a = script(new Simulation({ seed: 2026 }));
  const b = script(new Simulation({ seed: 2026 }));
  const c = script(new Simulation({ seed: 2027 }));
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('simulation: auto stress fires by itself and natural cancel clears an active scenario', () => {
  const sim = new Simulation({ seed: 99, autoStress: true });
  let sawScenario = false;
  for (let i = 0; i < 120; i++) {
    sim.step();
    if (sim.scenario) { sawScenario = true; break; }
  }
  assert.ok(sawScenario, 'autoStress should start a scenario within 12s');
  assert.equal(sim.autoNextAt !== null, true);
  sim.cancelScenario();
  assert.equal(sim.scenario, null);
  assert.equal(sim.getSnapshot().scenario.active, false);
  assert.equal(sim.getSnapshot().scenario.autoStress, true);
  assert.ok(sim.getSnapshot().events.some((e) => e.text.includes('Scenario cancelled')));
});

test('simulation: no self-trading — every own fill comes from external aggressive flow', () => {
  const sim = new Simulation({ seed: 17 });
  sim.startScenario('whipsaw', { intensity: 1.2 });
  run(sim, 8000);
  const s = sim.getSnapshot();
  assert.ok(s.fills.length > 0);
  for (const tr of s.trades) {
    if (tr.own) assert.ok(tr.makerOwner === undefined); // snapshot only exposes external taker side + own MM side
    if (tr.own) assert.notEqual(tr.takerSide, tr.mmSide);
  }
  // Book never contains a "taker" resting order; all resting MM orders are post-only quotes.
  for (const order of sim.book.orders.values()) {
    assert.ok(order.owner === 'mm' || order.owner === 'external');
    assert.ok(order.tag !== 'taker');
  }
});

test('snapshot: serializable and bounded after a long chaotic run', () => {
  const sim = new Simulation({ seed: 555, autoStress: true });
  run(sim, 240000); // four minutes of sim time including many random scenarios
  const s = sim.getSnapshot({ speed: 2, running: true });
  assert.doesNotThrow(() => JSON.stringify(s));
  assert.ok(s.candles.length <= 150);
  assert.ok(s.trades.length <= 24);
  assert.ok(s.fills.length <= 30);
  assert.ok(s.events.length <= 60);
  assert.ok(s.equityCurve.length <= 180);
  assert.ok(s.book.bids.length <= 10 && s.book.asks.length <= 10);
  assert.ok(s.portfolio.base >= -1e-9 && s.portfolio.quote >= -1e-9);
  assert.ok(Number.isFinite(s.portfolio.equity));
  approx(s.portfolio.totalPnl, s.portfolio.realizedPnl + s.portfolio.unrealizedPnl, 0.02);
  approx(s.portfolio.totalPnl, s.portfolio.equity - s.portfolio.initialEquity, 0.02);
  assert.ok(s.bot.reason.length > 0);
});
