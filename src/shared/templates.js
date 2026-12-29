/**
 * Setup-wizard templates. Each template is a plain config patch using only editable parameters.
 * TWAP suggestions pre-fill the order ticket; they are not auto-started.
 */
export const TEMPLATES = Object.freeze([
  {
    id: 'balanced',
    name: 'Balanced launch',
    icon: '⚖',
    tagline: 'Core ladder + chart cleanup',
    description: 'Default two-sided spread ladder with the half-step gap-fill mesh. No optional overlays — a clean baseline for the lab.',
    changes: {
      targetSpreadBps: 30, levels: 4, levelSpacingBps: 20, orderSize: 90,
      cleanupEnabled: true, cleanupRangeBps: 240, cleanupSize: 60,
      depthShaperEnabled: false, referenceSyncEnabled: false, kpiControllerEnabled: false,
      bandAction: 'halt', breakerAction: 'widen', spreadSlaBps: 50,
    },
    twap: null,
  },
  {
    id: 'depth_boost',
    name: 'Depth booster',
    icon: '▤',
    tagline: '±1/2/5% USDT targets + KPI controller',
    description: 'Turns on the depth shaper and the Exchange-KPI controller so spread only tightens and size only grows within guardrails.',
    changes: {
      targetSpreadBps: 24, levels: 5, levelSpacingBps: 16, orderSize: 90, spreadSlaBps: 50,
      depthShaperEnabled: true, depthTarget1Pct: 900, depthTarget2Pct: 2800, depthTarget5Pct: 6500,
      depthSideRatioPct: 50, depthMaxSizeMult: 2.5,
      kpiControllerEnabled: true, kpiRuleMaxSpreadBps: 120, kpiRuleMinDepth2Pct: 2800,
      kpiRuleWarnPct: 80, kpiTightenMaxPct: 40, kpiDepthBoostMaxPct: 80,
      cleanupEnabled: true, cleanupRangeBps: 240, cleanupSize: 60,
      referenceSyncEnabled: false, bandAction: 'halt', breakerAction: 'widen',
    },
    twap: null,
  },
  {
    id: 'reference_sync',
    name: 'Reference-synced',
    icon: '◎',
    tagline: 'Quotes follow the simulated index',
    description: 'Centres the ladder on the 3-venue reference feed. Stale feeds or deviations beyond the limit halt quoting; cleanup is trimmed to stay inside the pre-trade reference-distance check.',
    changes: {
      targetSpreadBps: 26, levels: 4, levelSpacingBps: 18, orderSize: 80, spreadSlaBps: 50,
      referenceSyncEnabled: true, referenceFollowSpeedPct: 15, referenceNoiseBps: 2,
      referenceStaleMs: 2500, referenceMaxDeviationBps: 150,
      cleanupEnabled: true, cleanupRangeBps: 120, cleanupSize: 50,
      depthShaperEnabled: false, kpiControllerEnabled: false,
      bandAction: 'halt', breakerAction: 'widen',
    },
    twap: null,
  },
  {
    id: 'defensive',
    name: 'Defensive guardrails',
    icon: '🛡',
    tagline: 'Wider ladder, tighter breaker, one-sided band',
    description: 'For volatile sessions: wider and smaller quotes, a faster breaker, a tighter daily drawdown latch and one-sided band behaviour outside the band.',
    changes: {
      targetSpreadBps: 50, levels: 4, levelSpacingBps: 25, orderSize: 60, spreadSlaBps: 90,
      breakerAction: 'widen', breakerWidenMult: 3.2, breakerSizeMult: 0.4,
      volatilityThresholdBps: 90, breakerCooldownMs: 8000,
      bandAction: 'one_sided', priceBandPct: 18, maxDailyDrawdownPct: 8,
      cleanupEnabled: true, cleanupRangeBps: 240, cleanupSize: 40,
      depthShaperEnabled: false, referenceSyncEnabled: false, kpiControllerEnabled: false,
    },
    twap: null,
  },
  {
    id: 'treasury_twap',
    name: 'Treasury TWAP sell',
    icon: '↘',
    tagline: 'MM ladder + passive TWAP distribution',
    description: 'Balanced market making with a pre-filled passive TWAP sell ticket. Children only trade against real external flow and count toward inventory caps.',
    changes: {
      targetSpreadBps: 30, levels: 4, levelSpacingBps: 20, orderSize: 90, spreadSlaBps: 50,
      cleanupEnabled: true, cleanupRangeBps: 240, cleanupSize: 60,
      depthShaperEnabled: false, referenceSyncEnabled: false, kpiControllerEnabled: false,
      bandAction: 'halt', breakerAction: 'widen', maxDailyDrawdownPct: 15,
    },
    twap: {
      side: 'sell', totalQty: 500, durationMs: 60000, maxVolumePct: 25, limitPrice: '',
      dailyCap: 10000, pauseOnDropPct: 3, label: 'Treasury tranche 1',
    },
  },
  {
    id: 'buyback_twap',
    name: 'Buyback TWAP',
    icon: '↗',
    tagline: 'MM ladder + passive TWAP buy',
    description: 'Balanced market making with a pre-filled passive TWAP buy ticket (USDT notional, max price, daily cap).',
    changes: {
      targetSpreadBps: 30, levels: 4, levelSpacingBps: 20, orderSize: 90, spreadSlaBps: 50,
      cleanupEnabled: true, cleanupRangeBps: 240, cleanupSize: 60,
      depthShaperEnabled: false, referenceSyncEnabled: false, kpiControllerEnabled: false,
      bandAction: 'halt', breakerAction: 'widen', maxDailyDrawdownPct: 15,
    },
    twap: {
      side: 'buy', totalQuote: 500, durationMs: 60000, maxVolumePct: 25, limitPrice: '',
      dailyCap: 10000, pauseOnDropPct: 0, label: 'Buyback tranche 1',
    },
  },
]);

export function getTemplate(id) {
  return TEMPLATES.find((t) => t.id === id) || null;
}
