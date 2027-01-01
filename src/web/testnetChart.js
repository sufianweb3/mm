// Dependency-free SVG chart for live testnet pool index history + real swap markers.

const W = 1000;
const H = 320;
const PLOT_L = 54;
const PLOT_R = 76;
const TOP = 22;
const BOTTOM = 264;
const PLOT_W = W - PLOT_L - PLOT_R;
const PLOT_H = BOTTOM - TOP;
const FONT = 'Satoshi, Segoe UI, system-ui, sans-serif';
const MONO = 'Satoshi, Segoe UI, system-ui, sans-serif';
const UP = '#1fb594';
const DOWN = '#e25a67';
const INK = '#0b0c10';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmtTick(t, span) {
  const d = new Date(t);
  if (!Number.isFinite(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (span < 5 * 60 * 1000) return `${hh}:${mm}:${String(d.getSeconds()).padStart(2, '0')}`;
  return `${hh}:${mm}`;
}

function fmtDay(t) {
  const d = new Date(t);
  if (!Number.isFinite(d.getTime())) return '';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Render the live testnet index history into an <svg>.
 * points: [{ t, indexPrice, priceNativePerToken, reserveTokenUi, reserveNativeUi, source, event? }]
 * Returns layout metadata for hover/tooltip hit-testing.
 */
export function renderTestnetChart(svg, points, { chainId = '', symbol = '', baseline = 1 } = {}, hoverIndex = null) {
  const pts = (points || [])
    .filter((p) => p && Number.isFinite(Number(p.t)) && Number.isFinite(Number(p.indexPrice)) && Number(p.indexPrice) > 0)
    .map((p) => ({ ...p, t: Number(p.t), indexPrice: Number(p.indexPrice) }))
    .sort((a, b) => a.t - b.t);

  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  if (pts.length === 0) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#7d8291" font-family="${FONT}" font-size="14">No pool history in this time range yet…</text>`;
    svg.setAttribute('aria-label', 'Live testnet pool price history waiting for samples');
    return null;
  }

  let t0 = pts[0].t;
  let t1 = pts[pts.length - 1].t;
  let span = t1 - t0;
  if (!(span > 0)) {
    span = 60_000;
    t0 -= 30_000;
    t1 += 30_000;
  }
  const xForTime = (t) => PLOT_L + ((t - t0) / span) * PLOT_W;

  let lo = Math.min(baseline, ...pts.map((p) => p.indexPrice));
  let hi = Math.max(baseline, ...pts.map((p) => p.indexPrice));
  if (!(hi > lo)) {
    const mid = (hi + lo) / 2;
    hi = mid + 0.002;
    lo = mid - 0.002;
  }
  const pad = Math.max((hi - lo) * 0.12, hi * 0.0008);
  lo -= pad;
  hi += pad;
  const yForPrice = (v) => TOP + ((hi - v) / (hi - lo)) * PLOT_H;

  const parts = [];
  parts.push(`<defs><clipPath id="tnPlotClip"><rect x="${PLOT_L}" y="${TOP}" width="${PLOT_W}" height="${PLOT_H}"/></clipPath></defs>`);

  // Horizontal grid + index labels.
  const yTicks = 5;
  for (let i = 0; i < yTicks; i++) {
    const v = lo + ((hi - lo) * i) / (yTicks - 1);
    const y = yForPrice(v);
    parts.push(`<line x1="${PLOT_L}" y1="${y.toFixed(2)}" x2="${PLOT_L + PLOT_W}" y2="${y.toFixed(2)}" stroke="#dfe2ef" stroke-width="1"/>`);
    parts.push(`<text x="${PLOT_L - 8}" y="${(y + 3.5).toFixed(2)}" text-anchor="end" fill="#7a7f8e" font-family="${MONO}" font-size="10">${v.toFixed(4)}</text>`);
  }

  // Baseline 1.0000 (initial deployment price) reference line.
  const yBase = yForPrice(baseline);
  if (yBase > TOP && yBase < BOTTOM) {
    parts.push(`<line x1="${PLOT_L}" y1="${yBase.toFixed(2)}" x2="${PLOT_L + PLOT_W}" y2="${yBase.toFixed(2)}" stroke="#0b0c10" stroke-width="1" stroke-dasharray="4 5" opacity="0.22"/>`);
    parts.push(`<text x="${PLOT_L + 6}" y="${(yBase - 6).toFixed(2)}" fill="#7a7f8e" font-family="${FONT}" font-size="9" font-weight="700" letter-spacing="0.06em">BASELINE 1.0000</text>`);
  }

  // X-axis time ticks.
  const tickCount = 5;
  const sameDay = new Date(pts[0].t).toDateString() === new Date(pts[pts.length - 1].t).toDateString();
  for (let i = 0; i < tickCount; i++) {
    const t = t0 + (span * i) / (tickCount - 1);
    const x = xForTime(t);
    parts.push(`<line x1="${x.toFixed(2)}" y1="${BOTTOM}" x2="${x.toFixed(2)}" y2="${BOTTOM + 4}" stroke="#c3c8d8" stroke-width="1"/>`);
    const label = span > 24 * 3600 * 1000 && !sameDay ? `${fmtDay(t)}` : fmtTick(t, span);
    parts.push(`<text x="${x.toFixed(2)}" y="${H - 14}" text-anchor="middle" fill="#7a7f8e" font-family="${MONO}" font-size="10">${esc(label)}</text>`);
  }

  // Break the line across large gaps (e.g. historical stress-run evidence → today's live samples).
  const gaps = [];
  for (let i = 1; i < pts.length; i++) gaps.push(pts[i].t - pts[i - 1].t);
  const sortedGaps = gaps.slice().sort((a, b) => a - b);
  const medianGap = sortedGaps.length ? sortedGaps[Math.floor(sortedGaps.length / 2)] : 0;
  const gapBreak = Math.max(10 * 60 * 1000, medianGap * 20);
  const segments = [];
  let seg = [0];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].t - pts[i - 1].t > gapBreak) {
      segments.push(seg);
      seg = [i];
    } else {
      seg.push(i);
    }
  }
  segments.push(seg);

  const xs = pts.map((p) => xForTime(p.t));
  const last = pts[pts.length - 1];
  const lastUp = last.indexPrice >= baseline;
  const lineColor = INK;

  parts.push('<g clip-path="url(#tnPlotClip)">');
  for (const indices of segments) {
    if (indices.length < 2) continue;
    const poly = indices.map((i) => `${xs[i].toFixed(2)},${yForPrice(pts[i].indexPrice).toFixed(2)}`).join(' ');
    const areaColor = pts[indices[indices.length - 1]].indexPrice >= baseline ? UP : DOWN;
    const baseBottom = BOTTOM.toFixed(2);
    const area = `${xs[indices[0]].toFixed(2)},${baseBottom} ${poly} ${xs[indices[indices.length - 1]].toFixed(2)},${baseBottom}`;
    parts.push(`<polygon points="${area}" fill="${areaColor}" opacity="0.07"/>`);
    parts.push(`<polyline points="${poly}" fill="none" stroke="${lineColor}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" opacity="0.82"/>`);
  }
  parts.push('</g>');

  // Real swap markers (buy = up triangle, sell = down triangle).
  for (let i = 0; i < pts.length; i++) {
    const ev = pts[i].event;
    if (!ev || ev.kind !== 'swap') continue;
    const x = xs[i];
    const y = yForPrice(pts[i].indexPrice);
    if (x < PLOT_L - 4 || x > PLOT_L + PLOT_W + 4 || y < TOP || y > BOTTOM) continue;
    const buy = ev.direction === 'buy';
    const color = buy ? UP : DOWN;
    const tri = buy
      ? `${x.toFixed(2)},${(y - 6.2).toFixed(2)} ${(x + 5).toFixed(2)},${(y + 4.2).toFixed(2)} ${(x - 5).toFixed(2)},${(y + 4.2).toFixed(2)}`
      : `${x.toFixed(2)},${(y + 6.2).toFixed(2)} ${(x + 5).toFixed(2)},${(y - 4.2).toFixed(2)} ${(x - 5).toFixed(2)},${(y - 4.2).toFixed(2)}`;
    parts.push(`<polygon points="${tri}" fill="${color}" stroke="#ffffff" stroke-width="1.2"/>`);
  }

  // Latest point dot + side tag.
  const lastX = xs[xs.length - 1];
  const lastY = yForPrice(last.indexPrice);
  parts.push(`<circle cx="${lastX.toFixed(2)}" cy="${lastY.toFixed(2)}" r="3.4" fill="#ffffff" stroke="${lastUp ? '#0b8170' : '#c93d4c'}" stroke-width="1.8"/>`);
  const tagY = clamp(lastY - 10, TOP, BOTTOM - 18);
  const tagLabel = last.indexPrice.toFixed(4);
  parts.push(`<g>
    <rect x="${(PLOT_L + PLOT_W + 6).toFixed(2)}" y="${tagY.toFixed(2)}" width="64" height="19" rx="7" fill="${lastUp ? '#0b8170' : '#c93d4c'}"/>
    <text x="${(PLOT_L + PLOT_W + 38).toFixed(2)}" y="${(tagY + 13.2).toFixed(2)}" text-anchor="middle" fill="#ffffff" font-family="${MONO}" font-size="10.5" font-weight="700">${tagLabel}</text>
  </g>`);

  // Hover crosshair.
  const validHover = Number.isInteger(hoverIndex) && hoverIndex >= 0 && hoverIndex < pts.length;
  if (validHover) {
    const hp = pts[hoverIndex];
    const hx = xs[hoverIndex];
    const hy = yForPrice(hp.indexPrice);
    parts.push(`<g pointer-events="none">
      <line x1="${hx.toFixed(2)}" y1="${TOP}" x2="${hx.toFixed(2)}" y2="${BOTTOM}" stroke="#0b0c10" stroke-width="1" stroke-dasharray="3 4" opacity="0.3"/>
      <line x1="${PLOT_L}" y1="${hy.toFixed(2)}" x2="${PLOT_L + PLOT_W}" y2="${hy.toFixed(2)}" stroke="#0b0c10" stroke-width="1" stroke-dasharray="3 4" opacity="0.2"/>
      <circle cx="${hx.toFixed(2)}" cy="${hy.toFixed(2)}" r="3.2" fill="#ffffff" stroke="#0b0c10" stroke-width="1.4"/>
    </g>`);
  }

  svg.innerHTML = parts.join('');
  svg.setAttribute(
    'aria-label',
    `Live testnet pool price history for ${chainId}. ${pts.length} samples, latest index ${last.indexPrice.toFixed(4)}${symbol ? `, native symbol ${symbol}` : ''}.`,
  );

  const indexAtX = (viewX) => {
    const target = t0 + clamp((viewX - PLOT_L) / PLOT_W, 0, 1) * span;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.abs(pts[i].t - target);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  };

  return {
    points: pts,
    hoverIndex: validHover ? hoverIndex : null,
    plot: { l: PLOT_L, right: PLOT_L + PLOT_W, top: TOP, bottom: BOTTOM, width: W, height: H, plotWidth: PLOT_W, plotHeight: PLOT_H },
    xForTime, yForPrice, xForIndex: (i) => xs[i], indexAtX,
  };
}
