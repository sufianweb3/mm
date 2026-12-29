import { PAIR } from './config.js';

/** Deterministic, fast PRNG (mulberry32). */
export function createRng(seed) {
  let a = (Number(seed) >>> 0) || 0x9e3779b9;
  const rng = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.range = (lo, hi) => lo + (hi - lo) * rng();
  rng.int = (lo, hi) => Math.floor(rng.range(lo, hi + 1));
  rng.chance = (p) => rng() < p;
  rng.pick = (arr) => arr[Math.floor(rng() * arr.length)];
  rng.normal = () => {
    // Box-Muller, no caching needed at this call rate.
    let u = 0;
    while (u === 0) u = rng();
    const v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return rng;
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function roundTo(v, decimals) {
  const f = 10 ** decimals;
  return Math.round((v + Number.EPSILON) * f) / f;
}

export function roundPrice(price, tickSize = PAIR.tickSize) {
  return roundTo(Math.max(tickSize, Math.round(price / tickSize) * tickSize), PAIR.priceDecimals);
}

export function floorQty(qty, step = PAIR.qtyStep) {
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  return roundTo(Math.floor(qty / step + 1e-9) * step, PAIR.qtyDecimals);
}

export function bpsDiff(a, b) {
  if (!a || !b) return 0;
  return ((a - b) / b) * 10000;
}

export function pctChange(a, b) {
  if (!a || !b) return 0;
  return ((a - b) / b) * 100;
}

export function formatSimTime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Remaining time text like "4.2s". */
export function secs(ms) {
  return `${Math.max(0, ms / 1000).toFixed(1)}s`;
}
