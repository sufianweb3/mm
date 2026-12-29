import { MAX_SKEW_BPS } from './config.js';
import { clamp, floorQty, roundPrice } from './utils.js';

const DEPTH_BANDS = [0.01, 0.02, 0.05];

/** Inventory skew fraction in [-1, 1]; positive means overweight token. */
export function inventorySkew(ratioPct, config) {
  return clamp((ratioPct - config.inventoryTargetPct) / config.maxInventoryDeviationPct, -1, 1);
}

/** Own notional depth (USDT) within ±1%, ±2% and ±5% of mid. */
export function ownDepthByBand(orders, mid) {
  const out = {};
  for (const p of DEPTH_BANDS) {
    let bid = 0;
    let ask = 0;
    const lo = mid * (1 - p);
    const hi = mid * (1 + p);
    for (const o of orders) {
      const value = o.price * o.qty;
      if (o.side === 'bid' && o.price >= lo - 1e-12 && o.price <= mid + 1e-12) bid += value;
      else if (o.side === 'ask' && o.price <= hi + 1e-12 && o.price >= mid - 1e-12) ask += value;
    }
    out[`p${Math.round(p * 100)}`] = { bid, ask, total: bid + ask };
  }
  return out;
}

function baseMeta(config, fair, reference) {
  return {
    quoting: false,
    reservation: fair,
    skewFrac: 0,
    skewBps: 0,
    halfSpreadBps: 0,
    cleanupEnabled: !!config.cleanupEnabled,
    cleanupSuspended: false,
    cleanupRangeBps: config.cleanupRangeBps,
    maxCleanupLevels: 0,
    gapsFilled: 0,
    desiredBase: 0,
    desiredCleanup: 0,
    priceSource: 'fair',
    referencePrice: reference && Number.isFinite(reference.price) ? reference.price : null,
    referenceDeviationBps: reference && Number.isFinite(reference.deviationBps) ? reference.deviationBps : null,
    controlSpreadTighten: 1,
    controlSizeBoost: 1,
    depthShaper: { enabled: !!config.depthShaperEnabled, active: false, multBid: 1, multAsk: 1 },
    depth: { p1: { bid: 0, ask: 0, total: 0 }, p2: { bid: 0, ask: 0, total: 0 }, p5: { bid: 0, ask: 0, total: 0 } },
  };
}

/**
 * Pure strategy function: (market state, inventory, params, reference, KPI control) -> desired orders.
 *
 * Ladder design
 *  - Base orders: `levels` per side starting at half the target spread, spaced by `levelSpacingBps`.
 *  - Reference price sync: when enabled and fresh, quotes are centred on the simulated reference
 *    feed instead of venue fair (risk guard pauses quoting if the feed goes stale or deviates).
 *  - Depth shaper: optional size multiplier so own USDT depth meets ±1/±2/±5% targets per side.
 *  - Exchange-KPI controller: may only tighten the spread target and boost size within guardrails.
 *  - Chart cleanup: a finer gap-fill mesh across the cleanup range, only into empty external bands.
 *  - Inventory skew shifts the whole ladder and rebalances bid/ask size.
 *  - Sizes are clipped to free balances (including fees) minus any balances reserved by TWAP jobs.
 */
export function buildDesiredOrders({
  config, fair, book, portfolio, risk, reference = null, control = null, reserved = null, t = 0,
}) {
  const state = risk.state;
  const emptyMeta = baseMeta(config, fair, reference);
  if (state !== 'ACTIVE' && state !== 'WIDENED') {
    return { orders: [], meta: emptyMeta };
  }

  const widened = state === 'WIDENED';
  let halfSpreadBps = (config.targetSpreadBps * (widened ? config.breakerWidenMult : 1)) / 2;
  let spreadTighten = 1;
  let sizeBoost = 1;
  if (!widened && control) {
    if (Number.isFinite(control.spreadTightenMult)) {
      spreadTighten = clamp(control.spreadTightenMult, 0.1, 1);
      halfSpreadBps = Math.max(1, halfSpreadBps * spreadTighten);
    }
    if (Number.isFinite(control.sizeBoostMult)) {
      sizeBoost = clamp(control.sizeBoostMult, 1, 3);
    }
  }

  const referenceUsed = !!(config.referenceSyncEnabled && reference
    && !reference.stale && Number.isFinite(reference.price) && reference.price > 0);
  const priceBase = referenceUsed ? reference.price : fair;
  const spacing = config.levelSpacingBps;
  const levels = config.levels;
  const ratioPct = risk.inventory?.ratioPct ?? portfolio.inventoryRatioPct ?? config.inventoryTargetPct;
  const skewFrac = inventorySkew(ratioPct, config);
  const reservation = priceBase * (1 - (skewFrac * MAX_SKEW_BPS * config.skewStrength) / 10000);
  const skewBps = ((priceBase - reservation) / priceBase) * 10000;

  const blockBids = !!(risk.blockBids ?? risk.inventory?.blockBids);
  const blockAsks = !!(risk.blockAsks ?? risk.inventory?.blockAsks);
  const sizeMult = widened ? config.breakerSizeMult : 1;
  const totalSizeMult = sizeMult * sizeBoost;
  const baseBidSize = floorQty(config.orderSize * totalSizeMult * clamp(1 - 0.45 * skewFrac, 0.25, 1.6));
  const baseAskSize = floorQty(config.orderSize * totalSizeMult * clamp(1 + 0.45 * skewFrac, 0.25, 1.6));

  const candidates = [];
  const priceAt = (side, distBps) => roundPrice(
    reservation * (side === 'bid' ? 1 - distBps / 10000 : 1 + distBps / 10000),
  );

  // Base ladder: always quoted on enabled sides, nearest levels first.
  for (let i = 0; i < levels; i++) {
    const distBps = halfSpreadBps + i * spacing;
    if (!blockBids && baseBidSize > 0) {
      candidates.push({ side: 'bid', price: priceAt('bid', distBps), qty: baseBidSize, tag: 'base', level: i });
    }
    if (!blockAsks && baseAskSize > 0) {
      candidates.push({ side: 'ask', price: priceAt('ask', distBps), qty: baseAskSize, tag: 'base', level: i });
    }
  }

  const orderBudget = Math.max(0, config.maxOpenOrders - (reserved?.openCount ?? 0));

  // Chart cleanup: a finer gap-fill mesh across the cleanup range. The base ladder sits on
  // every other mesh point (m = 0, 2, 4, ...); cleanup fills the gaps between base levels and
  // continues the half-step mesh outward, but only where the external book has no liquidity.
  const cleanupEnabled = !!config.cleanupEnabled;
  const cleanupSuspended = cleanupEnabled && widened;
  const gapStepBps = spacing / 2;
  const gapSlots = [];
  if (cleanupEnabled) {
    for (let m = 0; ; m++) {
      const distBps = halfSpreadBps + m * gapStepBps;
      if (distBps > config.cleanupRangeBps + 1e-9) break;
      const isBaseSlot = m % 2 === 0 && m / 2 < levels;
      if (!isBaseSlot) gapSlots.push({ distBps, m });
    }
  }
  const maxCleanupLevels = gapSlots.length;
  const toleranceBps = gapStepBps * 0.5;
  const cleanupSize = floorQty(config.cleanupSize * sizeBoost);
  let gapsFilled = 0;

  if (cleanupEnabled && !widened && cleanupSize > 0) {
    for (const { distBps, m } of gapSlots) {
      for (const side of ['bid', 'ask']) {
        if (candidates.length >= orderBudget) break;
        if (side === 'bid' && blockBids) continue;
        if (side === 'ask' && blockAsks) continue;
        const price = priceAt(side, distBps);
        if (!(price > 0)) continue;
        if (book.externalQtyNear(side, price, toleranceBps) > 0) continue;
        candidates.push({ side, price, qty: cleanupSize, tag: 'cleanup', level: m });
        gapsFilled++;
      }
    }
  }

  const feeMult = 1 + config.feeBps / 10000;
  const maxOrderQty = (side, price) => floorQty(
    config.maxOrderNotional / (price * (side === 'bid' ? feeMult : 1)),
  );

  // Depth shaper: scale resting candidates on each side (never beyond depthMaxSizeMult or
  // maxOrderNotional) until the USDT depth targets for ±1/±2/±5% are met. Disabled in the
  // defensive (WIDENED) state so the breaker's size cut is never undone. Balance clipping
  // and inventory side blocks still apply afterwards.
  const shaper = { enabled: !!config.depthShaperEnabled, active: false, multBid: 1, multAsk: 1 };
  const shaperEnabled = !!config.depthShaperEnabled && !widened;
  if (shaperEnabled && candidates.length > 0) {
    shaper.before = ownDepthByBand(candidates, priceBase);
    const targets = {
      p1: config.depthTarget1Pct,
      p2: config.depthTarget2Pct,
      p5: config.depthTarget5Pct,
    };
    const ratio = config.depthSideRatioPct / 100;
    const sides = [
      { side: 'bid', share: ratio, key: 'multBid' },
      { side: 'ask', share: 1 - ratio, key: 'multAsk' },
    ];
    for (const { side, share, key } of sides) {
      let mult = 1;
      for (const band of ['p1', 'p2', 'p5']) {
        const target = targets[band] * share;
        if (!(target > 0)) continue;
        const have = shaper.before[band][side];
        if (have >= target - 1e-9) continue;
        const need = have > 1e-9 ? target / have : config.depthMaxSizeMult;
        if (need > mult) mult = need;
      }
      mult = Math.min(mult, config.depthMaxSizeMult);
      if (mult <= 1 + 1e-9) continue;
      let adjusted = 0;
      for (const c of candidates) {
        if (c.side !== side) continue;
        const cap = maxOrderQty(c.side, c.price);
        const qty = floorQty(Math.min(c.qty * mult, cap));
        if (qty > c.qty) {
          c.qty = qty;
          adjusted++;
        }
      }
      shaper[key] = Number(mult.toFixed(3));
      if (adjusted > 0) shaper.active = true;
    }
  }

  // Clip candidate sizes to free balances minus balances already committed to TWAP child orders.
  // Bids reserve quote + fee; asks reserve base.
  let availQuote = Math.max(0, portfolio.quote - (reserved?.quote ?? 0));
  let availBase = Math.max(0, portfolio.base - (reserved?.base ?? 0));
  const orders = [];
  let desiredBase = 0;
  let desiredCleanup = 0;

  for (const c of candidates) {
    if (orders.length >= orderBudget) break;
    if (!(c.price > 0) || !(c.qty > 0)) continue;
    let qty = 0;
    if (c.side === 'bid') {
      const affordable = floorQty(availQuote / (c.price * feeMult));
      qty = Math.min(c.qty, affordable);
      if (qty > 0) availQuote -= qty * c.price * feeMult;
    } else {
      const affordable = floorQty(availBase);
      qty = Math.min(c.qty, affordable);
      if (qty > 0) availBase -= qty;
    }
    if (qty <= 0) continue;
    orders.push({ side: c.side, price: c.price, qty, tag: c.tag, level: c.level, t });
    if (c.tag === 'cleanup') desiredCleanup++;
    else desiredBase++;
  }

  const depth = ownDepthByBand(orders, priceBase);
  if (shaperEnabled) shaper.after = depth;

  return {
    orders,
    meta: {
      quoting: true,
      reservation,
      skewFrac,
      skewBps,
      halfSpreadBps,
      cleanupEnabled,
      cleanupSuspended,
      cleanupRangeBps: config.cleanupRangeBps,
      maxCleanupLevels,
      gapsFilled,
      desiredBase,
      desiredCleanup,
      priceSource: referenceUsed ? 'reference' : 'fair',
      referencePrice: reference && Number.isFinite(reference.price) ? reference.price : null,
      referenceDeviationBps: reference && Number.isFinite(reference.deviationBps) ? reference.deviationBps : null,
      controlSpreadTighten: spreadTighten,
      controlSizeBoost: sizeBoost,
      depthShaper: shaper,
      depth,
    },
  };
}
