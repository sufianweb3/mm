// Dependency-free SVG chart renderers for the LadderLab dashboard.

const W = 1000;
const H = 360;
const PLOT_L = 12;
const PLOT_R = 66;
const PRICE_TOP = 18;
const PRICE_BOTTOM = 296;
const VOL_TOP = 307;
const VOL_BOTTOM = 337;
const FONT_MONO = 'Cascadia Code, JetBrains Mono, Consolas, monospace';
const FONT_SANS = 'Segoe UI Variable, Segoe UI, system-ui, sans-serif';

const TONE_COLORS = {
  up: '#2dd4a7',
  down: '#ff607c',
  violet: '#a78bfa',
  danger: '#fb923c',
  neutral: '#8ea1b8',
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmtTime = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Render the live candlestick chart into an <svg> element.
 * Returns layout metadata used by the dashboard for crosshair/tooltip hit-testing.
 */
export function renderPriceChart(svg, state, hoverIndex = null) {
  const all = state.candles || [];
  const candles = all.slice(-120);
  if (candles.length === 0) {
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#71859c" font-family="${FONT_SANS}" font-size="14">Waiting for market ticks…</text>`;
    svg.setAttribute('aria-label', 'Price chart waiting for ticks');
    return null;
  }

  const params = state.bot.params;
  const fair = state.market.fair;
  const interval = params.candleIntervalMs || 1000;
  const plotW = W - PLOT_L - PLOT_R;
  const priceH = PRICE_BOTTOM - PRICE_TOP;
  const t0 = candles[0].t;
  const t1 = candles[candles.length - 1].t + interval;
  const span = Math.max(interval, t1 - t0);

  const xForTime = (t) => PLOT_L + ((t - t0) / span) * plotW;
  const fills = (state.fills || []).filter((f) => f.t >= t0 && f.t <= t1);

  let lo = Infinity;
  let hi = -Infinity;
  for (const c of candles) {
    lo = Math.min(lo, c.l);
    hi = Math.max(hi, c.h);
  }
  for (const f of fills) {
    lo = Math.min(lo, f.price);
    hi = Math.max(hi, f.price);
  }
  if (!(hi > lo)) {
    const bump = Math.max(0.002, lo * 0.003);
    hi += bump;
    lo -= bump;
  }
  const mid = (hi + lo) / 2;
  const pad = Math.max((hi - lo) * 0.14, mid * 0.0014);
  lo -= pad;
  hi += pad;
  const yForPrice = (p) => PRICE_TOP + ((hi - p) / (hi - lo)) * priceH;

  const parts = [];
  parts.push(`<defs>
    <clipPath id="plotClip"><rect x="${PLOT_L}" y="${PRICE_TOP}" width="${plotW}" height="${priceH}"/></clipPath>
    <filter id="softGlow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>`);

  // Horizontal grid + price axis.
  const yTicks = 5;
  for (let i = 0; i < yTicks; i++) {
    const v = lo + ((hi - lo) * i) / (yTicks - 1);
    const y = yForPrice(v);
    parts.push(`<line x1="${PLOT_L}" y1="${y.toFixed(2)}" x2="${PLOT_L + plotW}" y2="${y.toFixed(2)}" stroke="#1d2a3c" stroke-width="1"/>`);
    parts.push(`<text x="${PLOT_L + plotW + 9}" y="${(y + 3.5).toFixed(2)}" fill="#7f93aa" font-family="${FONT_MONO}" font-size="10.5">${v.toFixed(4)}</text>`);
  }

  // Scenario shading (planned window faint, elapsed window stronger, current edge marked).
  const sc = state.scenario;
  if (sc && sc.active) {
    const color = TONE_COLORS[sc.tone] || TONE_COLORS.violet;
    const rawStart = sc.startAt;
    const rawEnd = sc.startAt + sc.durationMs;
    const rawNow = sc.startAt + sc.elapsedMs;
    const xStart = clamp(xForTime(rawStart), PLOT_L, PLOT_L + plotW);
    const xEnd = clamp(xForTime(rawEnd), PLOT_L, PLOT_L + plotW);
    const xNow = clamp(xForTime(rawNow), PLOT_L, PLOT_L + plotW);
    if (xEnd > xStart) {
      parts.push(`<g clip-path="url(#plotClip)">
        <rect x="${xStart.toFixed(2)}" y="${PRICE_TOP}" width="${Math.max(0, xEnd - xStart).toFixed(2)}" height="${priceH}" fill="${color}" opacity="0.055"/>
        <rect x="${xStart.toFixed(2)}" y="${PRICE_TOP}" width="${Math.max(0, xNow - xStart).toFixed(2)}" height="${priceH}" fill="${color}" opacity="0.085"/>
      </g>`);
      if (xNow > PLOT_L && xNow < PLOT_L + plotW) {
        parts.push(`<line x1="${xNow.toFixed(2)}" y1="${PRICE_TOP}" x2="${xNow.toFixed(2)}" y2="${PRICE_BOTTOM}" stroke="${color}" stroke-width="1" stroke-dasharray="3 4" opacity="0.55"/>`);
      }
    }
    const label = `${sc.name.toUpperCase()} · ${Math.round(sc.progress * 100)}%`;
    const labelX = clamp(xStart + 9, PLOT_L + 7, PLOT_L + plotW - 136);
    parts.push(`<g>
      <rect x="${(labelX - 6).toFixed(2)}" y="${PRICE_TOP + 6}" width="${(label.length * 6.55 + 14).toFixed(2)}" height="19" rx="4" fill="#0b1320" opacity="0.82" stroke="${color}" stroke-opacity="0.35"/>
      <text x="${labelX.toFixed(2)}" y="${PRICE_TOP + 19.5}" fill="${color}" font-family="${FONT_SANS}" font-size="10" font-weight="700" letter-spacing="0.08em">${esc(label)}</text>
    </g>`);
  }

  // Volume panel.
  const maxVol = Math.max(1e-9, ...candles.map((c) => c.notional || c.v || 0));
  const maxVolH = VOL_BOTTOM - VOL_TOP;
  parts.push(`<line x1="${PLOT_L}" y1="${VOL_TOP - 8}" x2="${PLOT_L + plotW}" y2="${VOL_TOP - 8}" stroke="#172333" stroke-width="1"/>`);
  parts.push(`<text x="${PLOT_L + 2}" y="${VOL_BOTTOM - maxVolH + 9}" fill="#51657c" font-family="${FONT_SANS}" font-size="9" letter-spacing="0.08em">VOLUME (USDT)</text>`);

  // Time axis: ~6 evenly spaced candle labels.
  const stepIdx = Math.max(1, Math.floor((candles.length - 1) / 5));
  for (let i = 0; i < candles.length; i += stepIdx) {
    const x = xForTime(candles[i].t + interval / 2);
    if (x > PLOT_L + 20 && x < PLOT_L + plotW - 16) {
      parts.push(`<line x1="${x.toFixed(2)}" y1="${PRICE_BOTTOM}" x2="${x.toFixed(2)}" y2="${PRICE_BOTTOM + 4}" stroke="#2a3a50" stroke-width="1"/>`);
      parts.push(`<text x="${x.toFixed(2)}" y="${H - 8}" text-anchor="middle" fill="#667b93" font-family="${FONT_MONO}" font-size="10">${fmtTime(candles[i].t)}</text>`);
    }
  }
  if (candles.length > 1) {
    const lastX = xForTime(candles[candles.length - 1].t + interval / 2);
    if (Math.abs(lastX - xForTime(candles[Math.floor((candles.length - 1) / stepIdx) * stepIdx].t + interval / 2)) > 60 && lastX < PLOT_L + plotW - 12) {
      parts.push(`<text x="${lastX.toFixed(2)}" y="${H - 8}" text-anchor="middle" fill="#667b93" font-family="${FONT_MONO}" font-size="10">${fmtTime(candles[candles.length - 1].t)}</text>`);
    }
  }

  // Candle geometry.
  const slots = Math.max(candles.length, span / interval);
  const slotW = plotW / slots;
  const bodyW = clamp(slotW * 0.62, 2.2, 11);
  const xs = [];
  const upColor = '#2dd4a7';
  const downColor = '#ff607c';

  // Volume bars.
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const x = xForTime(c.t + interval / 2);
    xs.push(x);
    const vol = c.notional || c.v || 0;
    const vh = Math.max(1.2, (vol / maxVol) * maxVolH);
    const up = c.c >= c.o;
    parts.push(`<rect x="${(x - bodyW / 2).toFixed(2)}" y="${(VOL_BOTTOM - vh).toFixed(2)}" width="${bodyW.toFixed(2)}" height="${vh.toFixed(2)}" rx="0.6" fill="${up ? upColor : downColor}" opacity="${vol > 0 ? 0.34 : 0.1}"/>`);
  }

  // Fair-value line (close of each bucket equals simulated fair value).
  const fairPts = candles.map((c, i) => `${xs[i].toFixed(2)},${yForPrice(c.c).toFixed(2)}`).join(' ');
  parts.push(`<polyline points="${fairPts}" fill="none" stroke="#8fd3ff" stroke-width="1.15" opacity="0.62" clip-path="url(#plotClip)"/>`);

  // Candles.
  parts.push('<g clip-path="url(#plotClip)">');
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const x = xs[i];
    const up = c.c >= c.o;
    const color = up ? upColor : downColor;
    const yHigh = yForPrice(c.h);
    const yLow = yForPrice(c.l);
    const yOpen = yForPrice(c.o);
    const yClose = yForPrice(c.c);
    const top = Math.min(yOpen, yClose);
    const h = Math.max(1.25, Math.abs(yClose - yOpen));
    parts.push(`<line x1="${x.toFixed(2)}" y1="${yHigh.toFixed(2)}" x2="${x.toFixed(2)}" y2="${yLow.toFixed(2)}" stroke="${color}" stroke-width="1" opacity="0.9"/>`);
    parts.push(`<rect x="${(x - bodyW / 2).toFixed(2)}" y="${top.toFixed(2)}" width="${bodyW.toFixed(2)}" height="${h.toFixed(2)}" rx="0.7" fill="${color}"/>`);
  }
  parts.push('</g>');

  // Last price line + tag.
  const yLast = yForPrice(fair);
  const lastUp = candles[candles.length - 1].c >= candles[candles.length - 1].o;
  const lastColor = lastUp ? upColor : downColor;
  if (yLast >= PRICE_TOP && yLast <= PRICE_BOTTOM) {
    parts.push(`<line x1="${PLOT_L}" y1="${yLast.toFixed(2)}" x2="${PLOT_L + plotW}" y2="${yLast.toFixed(2)}" stroke="${lastColor}" stroke-width="1" stroke-dasharray="4 4" opacity="0.45"/>`);
    const tagY = clamp(yLast - 9, PRICE_TOP, PRICE_BOTTOM - 19);
    parts.push(`<g>
      <rect x="${PLOT_L + plotW + 3}" y="${tagY.toFixed(2)}" width="58" height="19" rx="4" fill="${lastColor}"/>
      <text x="${PLOT_L + plotW + 32}" y="${(tagY + 13.2).toFixed(2)}" text-anchor="middle" fill="#07121d" font-family="${FONT_MONO}" font-size="10.5" font-weight="700">${fair.toFixed(4)}</text>
    </g>`);
  }

  // Own fills: up triangle = MM buy, down triangle = MM sell.
  for (const f of fills) {
    const x = xForTime(f.t);
    const y = yForPrice(f.price);
    if (x < PLOT_L - 2 || x > PLOT_L + plotW + 2 || y < PRICE_TOP || y > PRICE_BOTTOM) continue;
    const buy = f.side === 'buy';
    const color = buy ? upColor : downColor;
    const pts = buy
      ? `${x.toFixed(2)},${(y - 5.5).toFixed(2)} ${(x + 4.6).toFixed(2)},${(y + 3.8).toFixed(2)} ${(x - 4.6).toFixed(2)},${(y + 3.8).toFixed(2)}`
      : `${x.toFixed(2)},${(y + 5.5).toFixed(2)} ${(x + 4.6).toFixed(2)},${(y - 3.8).toFixed(2)} ${(x - 4.6).toFixed(2)},${(y - 3.8).toFixed(2)}`;
    parts.push(`<polygon points="${pts}" fill="${color}" stroke="#07111d" stroke-width="1.1"/>`);
  }

  // Crosshair for hovered candle.
  const validHover = Number.isInteger(hoverIndex) && hoverIndex >= 0 && hoverIndex < candles.length;
  if (validHover) {
    const c = candles[hoverIndex];
    const x = xs[hoverIndex];
    const y = yForPrice(c.c);
    parts.push(`<g pointer-events="none">
      <line x1="${x.toFixed(2)}" y1="${PRICE_TOP}" x2="${x.toFixed(2)}" y2="${VOL_BOTTOM}" stroke="#9fb3c8" stroke-width="1" stroke-dasharray="3 4" opacity="0.5"/>
      <line x1="${PLOT_L}" y1="${y.toFixed(2)}" x2="${PLOT_L + plotW}" y2="${y.toFixed(2)}" stroke="#9fb3c8" stroke-width="1" stroke-dasharray="3 4" opacity="0.32"/>
      <circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3" fill="#f8fafc" stroke="#0b1320" stroke-width="1.2"/>
    </g>`);
  }

  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = parts.join('');
  svg.setAttribute(
    'aria-label',
    `Price chart for ${state.session.pair}. Simulated fair value ${fair.toFixed(4)}, session change ${state.market.changePct >= 0 ? '+' : ''}${state.market.changePct.toFixed(2)} percent. ${candles.length} one-second candles shown.`,
  );

  const indexAtX = (viewX) => {
    const targetT = t0 + clamp((viewX - PLOT_L) / plotW, 0, 1) * span;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < candles.length; i++) {
      const d = Math.abs(candles[i].t + interval / 2 - targetT);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  };

  return {
    candles, interval, hoverIndex: validHover ? hoverIndex : null,
    plot: { l: PLOT_L, right: PLOT_L + plotW, w: plotW, top: PRICE_TOP, bottom: PRICE_BOTTOM, width: W, height: H, volBottom: VOL_BOTTOM },
    xForTime, yForPrice, xForIndex: (i) => xs[i], indexAtX,
  };
}

/** Render a compact PnL sparkline with a zero baseline. */
export function renderSparkline(svg, values) {
  const Ws = 300;
  const Hs = 56;
  const pad = 6;
  const vals = (values || []).filter((v) => Number.isFinite(v));
  if (vals.length === 0) {
    svg.innerHTML = `<line x1="0" y1="${Hs / 2}" x2="${Ws}" y2="${Hs / 2}" stroke="#25364b" stroke-width="1" stroke-dasharray="3 4"/>`;
    return;
  }
  let lo = Math.min(...vals, 0);
  let hi = Math.max(...vals, 0);
  if (hi - lo < 0.02) { hi += 1; lo -= 1; }
  const padv = (hi - lo) * 0.12;
  lo -= padv;
  hi += padv;
  const xAt = (i) => (vals.length === 1 ? Ws / 2 : (i / (vals.length - 1)) * Ws);
  const yAt = (v) => pad + ((hi - v) / (hi - lo)) * (Hs - pad * 2);
  const pts = vals.map((v, i) => `${xAt(i).toFixed(2)},${yAt(v).toFixed(2)}`).join(' ');
  const last = vals[vals.length - 1];
  const color = last >= 0 ? '#2dd4a7' : '#ff607c';
  const y0 = yAt(0);
  const area = `${xAt(0).toFixed(2)},${y0.toFixed(2)} ${pts} ${xAt(vals.length - 1).toFixed(2)},${y0.toFixed(2)}`;
  svg.setAttribute('viewBox', `0 0 ${Ws} ${Hs}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.innerHTML = `
    <line x1="0" y1="${y0.toFixed(2)}" x2="${Ws}" y2="${y0.toFixed(2)}" stroke="#31445c" stroke-width="1" stroke-dasharray="3 4" opacity="0.8"/>
    <polygon points="${area}" fill="${color}" opacity="0.10"/>
    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <circle cx="${xAt(vals.length - 1).toFixed(2)}" cy="${yAt(last).toFixed(2)}" r="2.2" fill="${color}"/>
  `;
}
