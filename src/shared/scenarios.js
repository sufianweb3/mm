// Scenario catalog shared by the simulation engine and the browser UI.
// Each keyframe: [progress, priceOffsetBps, liquidity(0..1), flowBias(-1..1), flowMultiplier, spreadMultiplier, volatilityMultiplier]

const kf = (t, priceBps, liq, flow, flowMult, spreadMult, volMult) => ({
  t, priceBps, liq, flow, flowMult, spreadMult, volMult,
});

export const SCENARIOS = [
  {
    id: 'natural',
    name: 'Natural',
    icon: '≈',
    tone: 'neutral',
    durationMs: 0,
    description: 'Baseline two-way flow and a normal liquidity backdrop. Clears any active shock.',
    keyframes: [kf(0, 0, 1, 0, 1, 1, 1), kf(1, 0, 1, 0, 1, 1, 1)],
  },
  {
    id: 'pump',
    name: 'Pump',
    icon: '↑',
    tone: 'up',
    durationMs: 16000,
    description: 'Aggressive buys lift fair value while asks thin out. Ends about 9% higher.',
    keyframes: [
      kf(0.00, 0, 1.00, 0.25, 1.00, 1.00, 1.00),
      kf(0.10, 160, 0.80, 0.90, 1.45, 1.25, 1.35),
      kf(0.32, 900, 0.22, 1.00, 2.20, 2.20, 2.20),
      kf(0.46, 1080, 0.16, 0.85, 2.00, 2.50, 2.20),
      kf(0.68, 940, 0.42, 0.35, 1.35, 1.55, 1.45),
      kf(1.00, 900, 0.78, 0.10, 1.00, 1.08, 1.05),
    ],
  },
  {
    id: 'dump',
    name: 'Dump',
    icon: '↓',
    tone: 'down',
    durationMs: 16000,
    description: 'Aggressive sells press fair value lower while bids pull back. Ends about 9% lower.',
    keyframes: [
      kf(0.00, 0, 1.00, -0.25, 1.00, 1.00, 1.00),
      kf(0.10, -160, 0.80, -0.90, 1.45, 1.25, 1.35),
      kf(0.32, -900, 0.22, -1.00, 2.20, 2.20, 2.20),
      kf(0.46, -1080, 0.16, -0.85, 2.00, 2.50, 2.20),
      kf(0.68, -950, 0.42, -0.35, 1.35, 1.55, 1.45),
      kf(1.00, -910, 0.78, -0.10, 1.00, 1.08, 1.05),
    ],
  },
  {
    id: 'spike_up',
    name: 'Spike up',
    icon: '↗',
    tone: 'up',
    durationMs: 9000,
    description: 'A fast upside wick: fair jumps roughly 9% in about a second, then mean-reverts.',
    keyframes: [
      kf(0.00, 0, 1.00, 0.30, 1.00, 1.00, 1.00),
      kf(0.06, 760, 0.35, 1.00, 2.60, 2.40, 2.40),
      kf(0.12, 880, 0.18, 0.85, 2.20, 2.60, 2.40),
      kf(0.28, 300, 0.40, -0.35, 1.60, 1.80, 1.90),
      kf(0.50, 20, 0.72, -0.25, 1.15, 1.25, 1.25),
      kf(0.75, 0, 0.95, 0.00, 1.00, 1.00, 1.00),
      kf(1.00, 0, 1.00, 0.00, 1.00, 1.00, 1.00),
    ],
  },
  {
    id: 'spike_down',
    name: 'Spike down',
    icon: '↘',
    tone: 'down',
    durationMs: 9000,
    description: 'A fast downside wick: fair drops roughly 9% in about a second, then snaps back.',
    keyframes: [
      kf(0.00, 0, 1.00, -0.30, 1.00, 1.00, 1.00),
      kf(0.06, -760, 0.35, -1.00, 2.60, 2.40, 2.40),
      kf(0.12, -880, 0.18, -0.85, 2.20, 2.60, 2.40),
      kf(0.28, -300, 0.40, 0.35, 1.60, 1.80, 1.90),
      kf(0.50, -20, 0.72, 0.25, 1.15, 1.25, 1.25),
      kf(0.75, 0, 0.95, 0.00, 1.00, 1.00, 1.00),
      kf(1.00, 0, 1.00, 0.00, 1.00, 1.00, 1.00),
    ],
  },
  {
    id: 'whipsaw',
    name: 'Whipsaw',
    icon: '⇅',
    tone: 'violet',
    durationMs: 18000,
    description: 'Repeated two-way swings with thin books. Keeps the volatility breaker working.',
    keyframes: [
      kf(0.00, 0, 1.00, 0.20, 1.00, 1.00, 1.00),
      kf(0.08, 420, 0.55, 0.95, 1.90, 1.60, 1.70),
      kf(0.17, 760, 0.32, 0.90, 2.10, 2.20, 2.20),
      kf(0.35, -520, 0.22, -0.95, 2.20, 2.50, 2.40),
      kf(0.50, -860, 0.20, -0.90, 2.20, 2.50, 2.40),
      kf(0.67, 260, 0.32, 0.90, 2.00, 2.30, 2.20),
      kf(0.80, 620, 0.36, 0.75, 1.80, 2.00, 1.90),
      kf(0.93, 80, 0.62, -0.15, 1.15, 1.30, 1.30),
      kf(1.00, 110, 0.88, 0.00, 1.00, 1.05, 1.05),
    ],
  },
  {
    id: 'flash_crash',
    name: 'Flash crash',
    icon: '⚡',
    tone: 'danger',
    durationMs: 20000,
    description: 'A 28% collapse breaches the price band, halting quotes until fair recovers into range.',
    keyframes: [
      kf(0.00, 0, 1.00, -0.25, 1.00, 1.00, 1.00),
      kf(0.12, -900, 0.40, -1.00, 2.40, 2.30, 2.20),
      kf(0.25, -2700, 0.10, -1.00, 3.20, 3.00, 3.00),
      kf(0.38, -2850, 0.12, -0.90, 2.80, 2.80, 2.60),
      kf(0.60, -2200, 0.35, 0.35, 1.60, 2.00, 2.00),
      kf(0.82, -1750, 0.65, 0.15, 1.20, 1.40, 1.40),
      kf(1.00, -1650, 0.90, 0.00, 1.00, 1.08, 1.08),
    ],
  },
];

export const STRESS_SCENARIOS = SCENARIOS.filter((s) => s.id !== 'natural');
export const SCENARIO_BY_ID = Object.fromEntries(SCENARIOS.map((s) => [s.id, s]));

export function getScenario(id) {
  return SCENARIO_BY_ID[id] || null;
}

const smooth = (u) => u * u * (3 - 2 * u);
const lerp = (a, b, u) => a + (b - a) * u;

/** Sample a scenario at progress 0..1. Returns interpolated market modifiers. */
export function sampleScenario(def, progress) {
  const p = Math.max(0, Math.min(1, progress));
  const frames = def.keyframes;
  let a = frames[0];
  let b = frames[frames.length - 1];
  for (let i = 0; i < frames.length - 1; i++) {
    if (p >= frames[i].t && p <= frames[i + 1].t) {
      a = frames[i];
      b = frames[i + 1];
      break;
    }
  }
  const span = b.t - a.t;
  const u = span <= 0 ? 1 : smooth((p - a.t) / span);
  return {
    priceBps: lerp(a.priceBps, b.priceBps, u),
    liq: lerp(a.liq, b.liq, u),
    flow: lerp(a.flow, b.flow, u),
    flowMult: lerp(a.flowMult, b.flowMult, u),
    spreadMult: lerp(a.spreadMult, b.spreadMult, u),
    volMult: lerp(a.volMult, b.volMult, u),
  };
}
