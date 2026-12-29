export const PAIR = Object.freeze({
  symbol: 'TST/USDT',
  base: 'TST',
  quote: 'USDT',
  tickSize: 0.0001,
  priceDecimals: 4,
  qtyStep: 0.01,
  qtyDecimals: 2,
});

export const TICK_MS = 100;
export const MAX_SKEW_BPS = 16; // full inventory skew shifts the quote centre by at most this many bps

export const DEFAULT_CONFIG = Object.freeze({
  // Session / portfolio
  initialPrice: 1.0,
  initialBase: 10000,
  initialQuote: 10000,
  feeBps: 2,

  // Quoting
  targetSpreadBps: 30,
  levels: 4,
  levelSpacingBps: 20,
  orderSize: 90,
  refreshIntervalMs: 700,
  repriceThresholdBps: 6,
  skewStrength: 0.6,
  inventoryTargetPct: 50,
  maxInventoryDeviationPct: 25,

  // Chart cleanup (gap-fill ladder)
  cleanupEnabled: true,
  cleanupRangeBps: 240,
  cleanupSize: 60,

  // Depth shaper (USDT depth targets across both sides, split by side ratio)
  depthShaperEnabled: false,
  depthTarget1Pct: 500,
  depthTarget2Pct: 1600,
  depthTarget5Pct: 4500,
  depthSideRatioPct: 50, // % of each depth target on the bid side
  depthMaxSizeMult: 3,

  // Reference price sync (simulated index feed)
  referenceSyncEnabled: false,
  referenceFollowSpeedPct: 10, // % of the gap closed per 100ms tick
  referenceNoiseBps: 2,
  referenceStaleMs: 3000,
  referenceMaxDeviationBps: 80,

  // Risk guards
  priceBandPct: 22,
  bandAction: 'halt', // 'halt' | 'widen' | 'one_sided'
  volatilityWindowMs: 2000,
  volatilityThresholdBps: 140,
  breakerAction: 'widen', // 'widen' | 'pause'
  breakerCooldownMs: 5000,
  breakerWidenMult: 2.5,
  breakerSizeMult: 0.5,
  maxOpenOrders: 48,
  spreadSlaBps: 50,
  selfTradePolicy: 'PREVENT',

  // Pre-trade and per-bot limits / data guards
  maxOrderNotional: 2500,
  maxTotalNotional: 60000,
  maxNotionalPerMinute: 300000,
  maxDailyDrawdownPct: 15,
  dataStaleMs: 3000,
  maxClockSkewMs: 1000,

  // Exchange-KPI controller (rules are simulated venue thresholds)
  kpiControllerEnabled: false,
  kpiRuleMaxSpreadBps: 200,
  kpiRuleMinDepth2Pct: 2500,
  kpiRuleMinVolume24h: 50000,
  kpiRuleWarnPct: 80,
  kpiTightenMaxPct: 50,
  kpiDepthBoostMaxPct: 100,

  // Presentation
  candleIntervalMs: 1000,
});

// Editable fields exposed in the dashboard's Parameters dialog and the API.
export const EDITABLE_CONFIG = Object.freeze([
  'targetSpreadBps', 'levels', 'levelSpacingBps', 'orderSize', 'refreshIntervalMs',
  'skewStrength', 'maxInventoryDeviationPct', 'cleanupEnabled', 'cleanupRangeBps',
  'cleanupSize', 'priceBandPct', 'volatilityThresholdBps', 'breakerAction',
  'breakerCooldownMs', 'breakerWidenMult', 'breakerSizeMult', 'spreadSlaBps',
  'depthShaperEnabled', 'depthTarget1Pct', 'depthTarget2Pct', 'depthTarget5Pct',
  'depthSideRatioPct', 'depthMaxSizeMult',
  'referenceSyncEnabled', 'referenceFollowSpeedPct', 'referenceNoiseBps',
  'referenceStaleMs', 'referenceMaxDeviationBps',
  'bandAction', 'maxOrderNotional', 'maxTotalNotional', 'maxNotionalPerMinute',
  'maxDailyDrawdownPct', 'dataStaleMs', 'maxClockSkewMs',
  'kpiControllerEnabled', 'kpiRuleMaxSpreadBps', 'kpiRuleMinDepth2Pct',
  'kpiRuleMinVolume24h', 'kpiRuleWarnPct', 'kpiTightenMaxPct', 'kpiDepthBoostMaxPct',
]);

const LIMITS = {
  targetSpreadBps: [4, 500, 2],
  levels: [2, 8, 1],
  levelSpacingBps: [5, 100, 1],
  orderSize: [5, 5000, 5],
  refreshIntervalMs: [200, 5000, 50],
  skewStrength: [0, 1, 0.05],
  maxInventoryDeviationPct: [5, 45, 1],
  cleanupEnabled: 'boolean',
  cleanupRangeBps: [40, 800, 10],
  cleanupSize: [5, 5000, 5],
  priceBandPct: [5, 60, 1],
  volatilityThresholdBps: [30, 1000, 10],
  breakerAction: ['widen', 'pause'],
  breakerCooldownMs: [500, 20000, 100],
  breakerWidenMult: [1.2, 6, 0.1],
  breakerSizeMult: [0.1, 1, 0.05],
  spreadSlaBps: [4, 1000, 1],
  depthShaperEnabled: 'boolean',
  depthTarget1Pct: [0, 50000, 50],
  depthTarget2Pct: [0, 100000, 100],
  depthTarget5Pct: [0, 200000, 100],
  depthSideRatioPct: [10, 90, 5],
  depthMaxSizeMult: [1, 6, 0.5],
  referenceSyncEnabled: 'boolean',
  referenceFollowSpeedPct: [1, 100, 1],
  referenceNoiseBps: [0, 30, 1],
  referenceStaleMs: [500, 20000, 100],
  referenceMaxDeviationBps: [10, 1000, 5],
  bandAction: ['halt', 'widen', 'one_sided'],
  maxOrderNotional: [10, 100000, 50],
  maxTotalNotional: [100, 1000000, 100],
  maxNotionalPerMinute: [1000, 10000000, 1000],
  maxDailyDrawdownPct: [1, 50, 1],
  dataStaleMs: [500, 30000, 100],
  maxClockSkewMs: [100, 10000, 100],
  kpiControllerEnabled: 'boolean',
  kpiRuleMaxSpreadBps: [10, 1000, 5],
  kpiRuleMinDepth2Pct: [0, 500000, 100],
  kpiRuleMinVolume24h: [0, 10000000, 1000],
  kpiRuleWarnPct: [50, 95, 1],
  kpiTightenMaxPct: [0, 80, 5],
  kpiDepthBoostMaxPct: [0, 200, 10],
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** Validate and coerce an incoming config patch. Invalid values are ignored. */
export function sanitizeConfigPatch(patch, base = DEFAULT_CONFIG) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const key of EDITABLE_CONFIG) {
    if (!(key in patch)) continue;
    const rule = LIMITS[key];
    const raw = patch[key];
    if (rule === 'boolean') {
      if (typeof raw === 'boolean') out[key] = raw;
      continue;
    }
    if (Array.isArray(rule) && typeof rule[0] === 'string') {
      // Enum option.
      if (rule.includes(raw)) out[key] = raw;
      continue;
    }
    // Numeric range: [lo, hi, step].
    if (typeof raw !== 'number' && typeof raw !== 'string') continue;
    if (typeof raw === 'string' && raw.trim() === '') continue;
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    const [lo, hi, step] = rule;
    const snapped = lo + Math.round((clamp(n, lo, hi) - lo) / step) * step;
    out[key] = Number(clamp(snapped, lo, hi).toFixed(4));
  }

  // Cross-field consistency.
  const next = { ...base, ...out };
  if (next.cleanupRangeBps < next.levelSpacingBps * 2) {
    // Allow it, but there will simply be no cleanup levels beyond base; keep config valid.
  }
  if (next.spreadSlaBps < next.targetSpreadBps) {
    // An SLA below target spread would be impossible to meet; pull SLA up when patch touched either.
    if ('targetSpreadBps' in out || 'spreadSlaBps' in out) out.spreadSlaBps = next.targetSpreadBps;
  }
  return out;
}

/** Compute effective price-band limits from the fixed session anchor. */
export function priceBand(anchorPrice, bandPct) {
  const frac = bandPct / 100;
  return {
    anchor: anchorPrice,
    belowPct: bandPct,
    upperPct: bandPct,
    floor: anchorPrice * (1 - frac),
    ceiling: anchorPrice * (1 + frac),
  };
}
