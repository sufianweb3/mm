import { bpsDiff, clamp, floorQty, roundPrice } from './utils.js';

export const MARKET_MODEL = Object.freeze({
  normalSigmaPerSqrtSec: 0.00055, // ~5.5 bps per sqrt(second) before scenario multipliers
  normalMeanReversion: 0.006,     // weak pull toward the session anchor
  externalLevels: 9,
  externalBaseHalfSpreadBps: 4.5,
  externalHalfSpreadJitterBps: 3.5,
});

// Probability of an external background level existing at each ladder slot.
// Deliberately patchy even in calm markets so chart cleanup has gaps to fill.
const EXTERNAL_DENSITY = [1.25, 0.82, 0.60, 0.48, 0.40, 0.33, 0.28, 0.24, 0.20];

/**
 * Rebuild the external background book around fair value.
 * Liquidity and spreads are scenario-controlled. Called by the simulation.
 */
export function buildExternalBook(book, rng, { fair, t, props, halfSpreadJitter = 0 }) {
  book.cancelOwner('external');
  const liq = clamp(props.liq, 0.02, 1);
  const spreadMult = Math.max(0.5, props.spreadMult ?? 1);
  const extMid = fair * (1 + rng.normal() * 0.00004);

  const halfSpreadBps = clamp(
    (MARKET_MODEL.externalBaseHalfSpreadBps + rng() * MARKET_MODEL.externalHalfSpreadJitterBps)
      * (1 + (1 - liq) * 3.1) * (0.8 + 0.2 * spreadMult),
    2, 900,
  );
  const spacingBps = 11 * (1 + (1 - liq) * 2.2) * (0.85 + 0.15 * spreadMult);
  const sizeScale = 0.25 + 0.75 * liq;

  let count = 0;
  for (const side of ['bid', 'ask']) {
    const sign = side === 'bid' ? -1 : 1;
    for (let i = 0; i < MARKET_MODEL.externalLevels; i++) {
      const include = rng() < EXTERNAL_DENSITY[i] * liq;
      // Always draw the random numbers so omitted levels don't change the rest of the stream.
      const jitter = (rng() - 0.5) * 3.0;
      const size = floorQty((55 + rng() * 105) * sizeScale);
      if (!include || size <= 0) continue;
      const distBps = halfSpreadBps + i * spacingBps + jitter;
      const price = roundPrice(extMid * (1 + sign * distBps / 10000));
      const order = book.add({ owner: 'external', side, price, qty: size, t, tag: 'bg', level: i });
      if (order) count++;
    }
  }
  return { mid: extMid, halfSpreadBps, count };
}

/**
 * Generate aggressive external flow ("takers") for one tick and execute it against the book.
 * Flow direction/size comes from the active scenario or neutral natural-market parameters.
 */
export function generateTakerFlow(book, rng, { t, props, onMakerFill }) {
  const flowMult = clamp(props.flowMult ?? 1, 0.5, 5);
  const bias = clamp(props.flow ?? 0, -1, 1);
  const stressed = flowMult > 1.3;

  let pTrade = 0.36 * (0.55 + 0.45 * flowMult);
  if (stressed) pTrade *= 1.25;
  pTrade = clamp(pTrade, 0.05, 0.92);

  let count = 0;
  const trades = [];
  if (rng() < pTrade) {
    count = 1;
    if (rng() < 0.10 * flowMult) count = 2;
  }

  const buyProb = clamp(0.5 + 0.5 * bias * 0.96, 0.02, 0.98);
  const take = (takerSide, qty) => {
    const result = book.matchMarket(takerSide, qty, t, onMakerFill);
    if (result.filled > 0) {
      trades.push({
        takerSide,
        requested: qty,
        filled: result.filled,
        notional: result.notional,
        vwap: result.vwap,
        fillCount: result.fills.length,
      });
    }
  };

  for (let k = 0; k < count; k++) {
    const takerSide = rng() < buyProb ? 'buy' : 'sell';
    const qty = Math.max(0.02, floorQty((1.5 + Math.pow(rng(), 1.8) * 9.5) * (0.65 + 0.35 * flowMult)));
    take(takerSide, qty);
  }

  // Order flow has a fat tail: every so often a larger external taker ("block" / impulse)
  // sweeps several levels. This is what lets deeper base and cleanup orders actually trade.
  const sweepProb = rng();
  const pSweep = clamp(0.022 * (0.7 + 0.3 * flowMult) + (stressed ? 0.012 : 0), 0, 0.08);
  if (sweepProb < pSweep) {
    const takerSide = rng() < buyProb ? 'buy' : 'sell';
    const size = (55 + Math.pow(rng(), 1.5) * 330) * (0.55 + 0.45 * flowMult);
    take(takerSide, Math.max(0.02, floorQty(size)));
  }
  return trades;
}

/** Natural (no scenario) fair-value step. Weak mean reversion + lognormal noise. */
export function stepNaturalFair({ fair, anchor, dtSec, rng, props = null }) {
  const volMult = props?.volMult ?? 1;
  const sigma = MARKET_MODEL.normalSigmaPerSqrtSec * volMult;
  const reversion = MARKET_MODEL.normalMeanReversion * Math.log(anchor / fair) * dtSec;
  const shock = sigma * Math.sqrt(dtSec) * rng.normal();
  return Math.max(0.01, fair * Math.exp(reversion + shock));
}

export { bpsDiff };
