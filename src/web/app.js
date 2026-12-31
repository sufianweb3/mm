import { SCENARIOS } from '/shared/scenarios.js';
import { renderPriceChart, renderSparkline } from '/charts.js';
import { initV1, renderV1, signPatch } from '/v1.js';
import { initTestnet } from '/testnet.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const fmtPrice = (v, d = 4) => (Number.isFinite(Number(v)) ? Number(v).toFixed(d) : '—');
const money = (v, d = 2) => { const n = Number(v) || 0; return `${n < 0 ? '-' : ''}$${fmtNum(Math.abs(n), d)}`; };
const signedMoney = (v, d = 2) => { const n = Number(v) || 0; const s = n > 0.0000001 ? '+' : n < -0.0000001 ? '-' : ''; return `${s}$${fmtNum(Math.abs(n), d)}`; };
const signedPct = (v, d = 2) => { const n = Number(v) || 0; return `${n > 0.0000001 ? '+' : ''}${n.toFixed(d)}%`; };
const signClass = (v) => (v > 0.0000001 ? 'pos' : v < -0.0000001 ? 'neg' : 'flat');
const compactUsd = (v) => {
  const n = Number(v) || 0;
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${n < 0 ? '-' : ''}$${(abs / 1e6).toFixed(2)}m`;
  if (abs >= 1e4) return `${n < 0 ? '-' : ''}$${(abs / 1e3).toFixed(1)}k`;
  return money(n, 0);
};
const fmtTime = (ms, tenths = false) => {
  const total = Math.max(0, Number(ms) || 0);
  const s = Math.floor(total / 1000);
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return tenths ? `${mm}:${ss}.${Math.floor((total % 1000) / 100)}` : `${mm}:${ss}`;
};

// ------------------------------------------------------------------ App state

let state = null;
let source = null;
let connected = false;
let lastStateAt = 0;
let pendingControl = false;
let pendingPoll = false;
let tapeTab = 'fills';
let hoverIndex = null;
let chartMeta = null;
let lastActionsKey = null;
let toastTimer = null;

const SETTING_NUMBERS = [
  'targetSpreadBps', 'levels', 'levelSpacingBps', 'orderSize', 'refreshIntervalMs', 'skewStrengthPct',
  'cleanupRangeBps', 'cleanupSize', 'priceBandPct', 'volatilityThresholdBps', 'breakerCooldownMs',
  'breakerWidenMult', 'breakerSizeMult', 'maxInventoryDeviationPct', 'spreadSlaBps',
];

// ------------------------------------------------------------------ Scenario grid (built once, updated via classes)

function buildScenarioGrid() {
  const cards = SCENARIOS.map((s) => {
    const meta = s.id === 'natural' ? 'baseline' : `${Math.round(s.durationMs / 1000)}s`;
    return `<button type="button" class="scenario-card tone-${esc(s.tone)}" data-scenario="${esc(s.id)}" aria-pressed="false" title="${esc(s.description)}">
      <span class="sc-progress" aria-hidden="true"></span>
      <span class="sc-top">
        <span class="sc-icon" aria-hidden="true">${esc(s.icon)}</span>
        <span class="sc-name">${esc(s.name)}</span>
        <span class="sc-meta">${meta}</span>
      </span>
      <span class="sc-desc">${esc(s.description)}</span>
    </button>`;
  }).join('');
  const auto = `<div class="scenario-card auto-card" id="autoCard">
    <div class="auto-head">
      <span class="auto-title"><span class="sc-icon" aria-hidden="true">⟳</span><span class="sc-name">Auto stress</span></span>
      <label class="switch" title="Fire random scenarios periodically">
        <input type="checkbox" id="autoStressToggle" aria-label="Enable auto stress">
        <span class="switch-track"><i></i></span>
      </label>
    </div>
    <span class="auto-status" id="autoStressStatus">Off — toggle to fire random shocks.</span>
  </div>`;
  $('scenarioGrid').innerHTML = cards + auto;
}

function renderScenarios() {
  const sc = state.scenario;
  const activeId = sc.active ? sc.id : 'natural';
  for (const btn of $('scenarioGrid').querySelectorAll('[data-scenario]')) {
    const id = btn.dataset.scenario;
    const active = id === activeId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active && sc.active) btn.style.setProperty('--p', `${clamp(sc.progress * 100, 0, 100).toFixed(1)}%`);
    else btn.style.removeProperty('--p');
  }

  const toggle = $('autoStressToggle');
  const autoCard = $('autoCard');
  const status = $('autoStressStatus');
  if (toggle) {
    if (document.activeElement !== toggle) toggle.checked = !!sc.autoStress;
    autoCard.classList.toggle('armed', !!sc.autoStress);
  }
  if (status) {
    let html;
    if (!sc.autoStress) html = 'Off — toggle to fire random shocks.';
    else if (sc.active) html = 'Armed — next shock after this one ends.';
    else if (sc.autoNextInMs !== null && sc.autoNextInMs !== undefined) html = `Armed — next shock in about <b>${Math.ceil(sc.autoNextInMs / 1000)}s</b>.`;
    else html = 'Armed — waiting for the next window.';
    status.innerHTML = html;
  }

  const prog = $('scenarioProgress');
  if (!sc.active) {
    prog.hidden = true;
    return;
  }
  prog.hidden = false;
  prog.className = `scenario-progress tone-${sc.tone}`;
  $('spName').textContent = sc.name;
  $('spIntensity').textContent = `${Math.round(sc.intensity * 100)}% intensity`;
  $('spRemain').textContent = `${(sc.remainingMs / 1000).toFixed(1)}s remaining`;
  $('spBar').style.width = `${clamp(sc.progress * 100, 0, 100).toFixed(1)}%`;
}

// ------------------------------------------------------------------ Top bar

function setConnected(next) {
  connected = !!next;
  const banner = $('connBanner');
  if (banner) banner.hidden = connected;
  const dot = $('feedDot');
  if (dot) dot.className = `status-dot ${connected ? (state && !state.running ? 'paused' : 'live') : 'disconnected'}`;
}

function renderTopbar() {
  $('simClock').textContent = fmtTime(state.session.t);
  const dot = $('feedDot');
  dot.className = `status-dot ${!connected ? 'disconnected' : state.running ? 'live' : 'paused'}`;
  $('connBanner').hidden = connected;

  for (const btn of $('speedControl').querySelectorAll('button[data-speed]')) {
    const active = Number(btn.dataset.speed) === Number(state.speed);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const pauseBtn = $('pauseSimBtn');
  pauseBtn.textContent = state.running ? 'Pause sim' : 'Resume sim';
  pauseBtn.classList.toggle('btn-ghost', state.running);
  pauseBtn.classList.toggle('btn-warn', !state.running);

  $('seedLabel').textContent = `seed ${state.session.seed} · ${Math.round(1000 / state.session.tickMs)} ticks/s · ${state.speed}× speed`;
}

// ------------------------------------------------------------------ Stat strip

function renderStats() {
  const mkt = state.market;
  const m = state.metrics;
  const p = state.bot.params;

  const fair = $('statFair');
  fair.textContent = fmtPrice(mkt.fair, 4);
  fair.className = `stat-value ${signClass(mkt.changePct)}`;
  $('statFairSub').innerHTML = `<span class="${signClass(mkt.changePct)}">${signedPct(mkt.changePct, 2)}</span> vs open · range ${fmtPrice(mkt.low, 4)}–${fmtPrice(mkt.high, 4)}`;

  const spread = $('statSpread');
  spread.textContent = m.quoteSpreadBps === null || m.quoteSpreadBps === undefined ? '—' : `${m.quoteSpreadBps.toFixed(1)} bps`;
  spread.className = `stat-value ${state.bot.state === 'WIDENED' ? 'warn' : ''}`;
  $('statSpreadSub').textContent = `target ${p.targetSpreadBps} bps · book ${mkt.spreadBps !== null && mkt.spreadBps !== undefined ? `${mkt.spreadBps.toFixed(1)} bps` : '—'}`;

  $('statUptime').textContent = `${Number(m.quoteUptimePct).toFixed(1)}%`;
  $('statUptimeSub').textContent = `${m.samples} samples · both sides live`;

  const sla = $('statSla');
  sla.textContent = `${Number(m.spreadUptimePct).toFixed(1)}%`;
  sla.className = `stat-value ${m.samples > 10 ? (m.spreadUptimePct >= 95 ? 'pos' : m.spreadUptimePct >= 80 ? 'warn' : 'neg') : ''}`;
  $('statSlaSub').textContent = `quoted spread ≤ ${m.spreadSlaBps} bps`;

  $('statDepth').textContent = compactUsd(m.depth2Pct.total);
  $('statDepthSub').textContent = `bids ${compactUsd(m.depth2Pct.bid)} · asks ${compactUsd(m.depth2Pct.ask)}`;

  $('statFills').textContent = String(m.fills.total);
  $('statFillsSub').textContent = `base ${m.fills.base} · cleanup ${m.fills.cleanup}`;
}

// ------------------------------------------------------------------ Chart + tooltip

function updateChartTooltip() {
  const tt = $('chartTooltip');
  const svg = $('priceChart');
  if (hoverIndex === null || !chartMeta || chartMeta.hoverIndex === null || !chartMeta.candles[chartMeta.hoverIndex]) {
    tt.hidden = true;
    return;
  }
  const idx = chartMeta.hoverIndex;
  const c = chartMeta.candles[idx];
  const interval = chartMeta.interval;
  const delta = c.o ? ((c.c - c.o) / c.o) * 100 : 0;
  const bucketFills = (state.fills || []).filter((f) => f.t >= c.t && f.t < c.t + interval);
  let fillLine = '';
  if (bucketFills.length > 0) {
    const items = bucketFills.slice(0, 3).map((f) => `${f.side} ${Number(f.qty).toFixed(2)} @ ${Number(f.price).toFixed(4)}`).join(' · ');
    const extra = bucketFills.length > 3 ? ` +${bucketFills.length - 3} more` : '';
    fillLine = `<div class="tt-fills">${bucketFills.length} MM fill${bucketFills.length === 1 ? '' : 's'}: ${esc(items + extra)}</div>`;
  }
  tt.innerHTML = `<div class="tt-time">${fmtTime(c.t)} – ${fmtTime(c.t + interval)}</div>
    <div class="tt-grid">
      <span>Open</span><b>${fmtPrice(c.o)}</b>
      <span>High</span><b>${fmtPrice(c.h)}</b>
      <span>Low</span><b>${fmtPrice(c.l)}</b>
      <span>Close</span><b class="${signClass(delta)}">${fmtPrice(c.c)}</b>
      <span>Change</span><b class="${signClass(delta)}">${signedPct(delta, 2)}</b>
      <span>Volume</span><b>${fmtNum(c.v, 2)} TST</b>
    </div>${fillLine}`;
  tt.hidden = false;

  const rect = svg.getBoundingClientRect();
  const tw = tt.offsetWidth || 190;
  const th = tt.offsetHeight || 150;
  const px = (chartMeta.xForIndex(idx) / 1000) * rect.width;
  const py = (chartMeta.yForPrice(c.c) / 360) * rect.height;
  let left = px + 14;
  if (left + tw > rect.width - 4) left = px - tw - 14;
  left = clamp(left, 4, Math.max(4, rect.width - tw - 4));
  let top = py - th - 12;
  if (top < 4) top = py + 16;
  top = clamp(top, 4, Math.max(4, rect.height - th - 4));
  tt.style.left = `${left.toFixed(1)}px`;
  tt.style.top = `${top.toFixed(1)}px`;
}

function renderChartCard() {
  const svg = $('priceChart');
  chartMeta = renderPriceChart(svg, state, hoverIndex);
  if (hoverIndex !== null && (!chartMeta || chartMeta.hoverIndex === null)) hoverIndex = null;
  const mkt = state.market;
  $('chartSessionStats').textContent = `Session range ${fmtPrice(mkt.low)} – ${fmtPrice(mkt.high)} · ${state.candles.length} candles shown · ${state.metrics.totalTrades} trade prints`;
  const sc = state.scenario;
  $('chartScenarioNote').textContent = sc.active
    ? `Active shock: ${sc.name} · ${(sc.remainingMs / 1000).toFixed(1)}s remaining`
    : sc.autoStress ? 'Natural market · auto stress armed' : 'Natural market · no active shock';
  updateChartTooltip();
}

// ------------------------------------------------------------------ Book cleanup view

function cleanupStateOf(bot) {
  const meta = bot.meta;
  if (!meta.cleanupEnabled) return { key: 'off', label: 'OFF' };
  if (meta.cleanupSuspended) return { key: 'warn', label: 'SUSPENDED' };
  if (!meta.quoting) return { key: 'off', label: 'IDLE' };
  return { key: 'on', label: 'ON' };
}

function bookRowsHtml(levels, side, maxQty) {
  if (!levels || levels.length === 0) {
    return `<div class="book-empty">No resting ${side === 'bid' ? 'bids' : 'asks'}</div>`;
  }
  return levels.map((l) => {
    const pct = (q) => (maxQty > 0 ? Math.max(0, (q / maxQty) * 100) : 0);
    const segs = [];
    if (l.external > 0) segs.push(`<i class="seg-ext" style="width:${pct(l.external).toFixed(2)}%"></i>`);
    if (l.base > 0) segs.push(`<i class="seg-base" style="width:${pct(l.base).toFixed(2)}%"></i>`);
    if (l.cleanup > 0) segs.push(`<i class="seg-clean" style="width:${pct(l.cleanup).toFixed(2)}%"></i>`);
    const detail = `External ${Number(l.external).toFixed(2)} · MM base ${Number(l.base).toFixed(2)} · MM cleanup ${Number(l.cleanup).toFixed(2)}`;
    const mark = l.cleanup > 0 ? '<span class="cleanup-mark" title="Includes chart-cleanup filler">C</span>' : '';
    return `<div class="book-row ${side}${l.cleanup > 0 ? ' has-cleanup' : ''}" title="${esc(detail)}" aria-label="${side === 'bid' ? 'Bid' : 'Ask'} ${Number(l.price).toFixed(4)}: ${esc(detail)}">
      <span class="book-price">${Number(l.price).toFixed(4)}</span>
      <span class="book-bar">${segs.join('')}</span>
      <span class="book-qty">${fmtNum(l.qty, 2)}${mark}</span>
    </div>`;
  }).join('');
}

function renderBook() {
  const { bids, asks } = state.book;
  const b = state.bot;
  const cs = cleanupStateOf(b);
  const gaps = b.meta.gapsFilled || 0;
  $('bookStats').innerHTML = `<span class="chip-state chip-${cs.key}">Chart cleanup: ${cs.label}</span>
    <span><b>${b.counts.cleanup}</b> cleanup orders</span>
    <span><b>${b.counts.base}</b> base orders</span>
    <span><b>${gaps}</b> gap slot${gaps === 1 ? '' : 's'} targeted · mesh ±${(b.meta.cleanupRangeBps / 100).toFixed(2)}%</span>`;
  const maxQty = Math.max(1e-9, ...bids.map((l) => l.qty), ...asks.map((l) => l.qty));
  $('bidsRows').innerHTML = bookRowsHtml(bids, 'bid', maxQty);
  $('asksRows').innerHTML = bookRowsHtml(asks, 'ask', maxQty);
}

// ------------------------------------------------------------------ Tape

function renderTape() {
  const fillsMode = tapeTab === 'fills';
  $('tabFills').classList.toggle('active', fillsMode);
  $('tabFills').setAttribute('aria-selected', fillsMode ? 'true' : 'false');
  $('tabTrades').classList.toggle('active', !fillsMode);
  $('tabTrades').setAttribute('aria-selected', !fillsMode ? 'true' : 'false');
  const body = $('tapeBody');
  body.className = `tape-body ${fillsMode ? 'mode-fills' : 'mode-trades'}`;
  const prevScroller = body.querySelector('.tape-scroll');
  const scrollTop = prevScroller ? prevScroller.scrollTop : 0;

  let html;
  if (fillsMode) {
    const fills = state.fills || [];
    if (fills.length === 0) {
      html = '<div class="tape-empty"><b>No MM fills yet</b><span>Trigger a scenario to wake the simulated flow.</span></div>';
    } else {
      const head = '<div class="tape-head"><span>Time</span><span>Side</span><span>Price</span><span>Qty</span><span>Tag</span><span>Edge</span></div>';
      const rows = fills.map((f) => `<div class="tape-row">
        <span class="tape-time">${fmtTime(f.t, true)}</span>
        <span><span class="side-badge ${f.side}">${f.side === 'buy' ? 'BUY' : 'SELL'}</span></span>
        <span class="tape-price">${Number(f.price).toFixed(4)}</span>
        <span>${fmtNum(f.qty, 2)}</span>
        <span><span class="tag-badge ${f.tag}">${f.tag === 'cleanup' ? 'CLEANUP' : 'BASE'}</span></span>
        <span class="${signClass(f.edge)}">${signedMoney(f.edge, 2)}</span>
      </div>`).join('');
      html = `<div class="tape-scroll">${head}${rows}</div>`;
    }
  } else {
    const trades = state.trades || [];
    if (trades.length === 0) {
      html = '<div class="tape-empty"><b>No market prints yet</b><span>Simulated flow will appear here.</span></div>';
    } else {
      const head = '<div class="tape-head"><span>Time</span><span>Taker</span><span>Price</span><span>Qty</span><span>Counterparty</span></div>';
      const rows = trades.map((tr) => {
        const cp = tr.own
          ? (tr.tag === 'cleanup' ? '<span class="cp-fill">MM CLEANUP</span>' : '<span class="cp-mm">MM BASE</span>')
          : '<span class="cp-ext">EXTERNAL</span>';
        return `<div class="tape-row${tr.own ? ' own' : ''}">
          <span class="tape-time">${fmtTime(tr.t, true)}</span>
          <span><span class="side-badge ${tr.takerSide}">${tr.takerSide === 'buy' ? 'BUY' : 'SELL'}</span></span>
          <span class="tape-price">${Number(tr.price).toFixed(4)}</span>
          <span>${fmtNum(tr.qty, 2)}</span>
          <span>${cp}</span>
        </div>`;
      }).join('');
      html = `<div class="tape-scroll">${head}${rows}</div>`;
    }
  }
  body.innerHTML = html;
  const nextScroller = body.querySelector('.tape-scroll');
  if (nextScroller && scrollTop > 0) nextScroller.scrollTop = scrollTop;
}

// ------------------------------------------------------------------ Portfolio

function renderPortfolio() {
  const p = state.portfolio;
  const sg = signClass(p.totalPnl);
  $('pfPnl').textContent = signedMoney(p.totalPnl, 2);
  $('pfPnl').className = `pnl-value ${sg}`;
  $('pfPnlPct').textContent = signedPct(p.totalPnlPct, 2);
  $('pfPnlPct').className = `pnl-pct ${sg}`;
  $('pfEquity').textContent = money(p.equity, 2);
  $('pfRealized').textContent = signedMoney(p.realizedPnl, 2);
  $('pfRealized').className = signClass(p.realizedPnl);
  $('pfUnrealized').textContent = signedMoney(p.unrealizedPnl, 2);
  $('pfUnrealized').className = signClass(p.unrealizedPnl);
  $('pfFees').textContent = money(p.feesPaid, 2);
  $('pfEdge').textContent = signedMoney(p.edgeVsFair, 2);
  $('pfEdge').className = signClass(p.edgeVsFair);
  renderSparkline($('equitySpark'), state.equityCurve.map((pt) => pt.pnl));
}

// ------------------------------------------------------------------ Bot card

const STATE_INFO = {
  ACTIVE: { cls: 'state-active', sub: 'two-sided quoting' },
  WIDENED: { cls: 'state-widened', sub: 'defensive mode' },
  HALTED: { cls: 'state-halted', sub: 'quotes pulled' },
  PAUSED: { cls: 'state-paused', sub: 'operator hold' },
  KILLED: { cls: 'state-killed', sub: 'latched — rearm needed' },
};

function setCheckRow(rowId, badgeId, detailId, { badge, tone, detail }) {
  const row = $(rowId);
  row.className = `check-row${tone && tone !== 'ok' ? ` row-${tone}` : ''}`;
  const b = $(badgeId);
  b.textContent = badge;
  b.className = `mini-badge ${tone}`;
  $(detailId).textContent = detail;
}

function renderBot() {
  const b = state.bot;
  const r = state.risk;
  const meta = b.meta;
  const info = STATE_INFO[b.state] || STATE_INFO.ACTIVE;
  const oneSided = b.state === 'ACTIVE' && (r.inventory.blockBids || r.inventory.blockAsks);

  const pill = $('botStatePill');
  pill.textContent = b.state;
  pill.className = `state-pill ${info.cls}`;
  $('botStateSub').textContent = oneSided
    ? (r.inventory.blockBids ? 'one-sided · bids paused' : 'one-sided · asks paused')
    : info.sub;
  $('botReason').textContent = b.reason || '';

  const actionsKey = `${b.state}|${b.paused}|${b.locked}`;
  if (actionsKey !== lastActionsKey) {
    lastActionsKey = actionsKey;
    const box = $('botActions');
    if (b.locked) {
      box.innerHTML = '<button type="button" class="btn btn-warn" data-bot-action="rearm">Rearm bot</button>';
    } else {
      box.innerHTML = `<button type="button" class="btn btn-soft" data-bot-action="${b.paused ? 'resume' : 'pause'}">${b.paused ? 'Resume bot' : 'Pause bot'}</button>
        <button type="button" class="btn btn-danger" data-bot-action="kill">Kill switch</button>`;
    }
  }

  const br = r.breaker;
  const movePct = `${br.signedReturnBps >= 0 ? '+' : ''}${(br.signedReturnBps / 100).toFixed(2)}%`;
  const limitPct = `${(br.thresholdBps / 100).toFixed(2)}%`;
  const windowSec = `${(br.windowMs / 1000).toFixed(1)}s`;
  if (br.active) {
    const pauseMode = br.action === 'pause';
    setCheckRow('rowBreaker', 'breakerBadge', 'breakerDetail', {
      badge: `${pauseMode ? 'PAUSED' : 'WIDENED'} ${Math.ceil(br.remainingMs / 1000)}s`,
      tone: pauseMode ? 'danger' : 'warn',
      detail: `${windowSec} move ${movePct} / ${limitPct} limit · ${br.trips} trip${br.trips === 1 ? '' : 's'} · ${(br.cooldownMs / 1000).toFixed(1)}s cooldown`,
    });
  } else {
    setCheckRow('rowBreaker', 'breakerBadge', 'breakerDetail', {
      badge: 'CLEAR', tone: 'ok',
      detail: `${windowSec} move ${movePct} / ${limitPct} limit · ${br.trips} trip${br.trips === 1 ? '' : 's'} · mode ${br.action === 'pause' ? 'pause' : `widen ${br.widenMult}×`}`,
    });
  }

  const band = r.band;
  setCheckRow('rowBand', 'bandBadge', 'bandDetail', {
    badge: band.outside ? 'BREACHED' : 'INSIDE',
    tone: band.outside ? 'danger' : 'ok',
    detail: `${fmtPrice(band.floor)} – ${fmtPrice(band.ceiling)} · ±${band.bandPct}% · fair ${fmtPrice(state.market.fair)}`,
  });

  const inv = r.inventory;
  const invBlocked = inv.blockBids || inv.blockAsks;
  setCheckRow('rowInv', 'invGuardBadge', 'invGuardDetail', {
    badge: inv.blockBids ? 'BIDS PAUSED' : inv.blockAsks ? 'ASKS PAUSED' : 'OPEN',
    tone: invBlocked ? 'warn' : 'ok',
    detail: `Token weight ${inv.ratioPct.toFixed(1)}% · target ${inv.targetPct}% · guard ±${inv.maxDeviationPp}pp`,
  });

  const cs = cleanupStateOf(b);
  let cleanupTone = 'ok';
  let cleanupDetail;
  let cleanupBadge = cs.label;
  if (!meta.cleanupEnabled) {
    cleanupTone = 'off';
    cleanupDetail = 'Disabled in parameters — only the base ladder is quoted.';
  } else if (meta.cleanupSuspended) {
    cleanupTone = 'warn';
    cleanupDetail = 'Suspended by the volatility breaker; resumes when spreads normalise.';
  } else if (!meta.quoting) {
    cleanupTone = 'off';
    cleanupDetail = 'Idle while the bot is not quoting.';
  } else {
    cleanupTone = 'ok';
    cleanupDetail = `${meta.maxCleanupLevels} gap slots/side to ±${(meta.cleanupRangeBps / 100).toFixed(2)}% · ${meta.gapsFilled} gap order${meta.gapsFilled === 1 ? '' : 's'} targeted`;
  }
  setCheckRow('rowCleanup', 'cleanupBadge', 'cleanupDetail', { badge: cleanupBadge, tone: cleanupTone, detail: cleanupDetail });

  $('botBaseCount').textContent = String(b.counts.base);
  $('botCleanupCount').textContent = String(b.counts.cleanup);
  $('botChurn').textContent = `${b.counts.placed} / ${b.counts.cancelled}`;
}

// ------------------------------------------------------------------ Inventory

function renderInventory() {
  const p = state.portfolio;
  const inv = state.risk.inventory;
  const ratio = clamp(inv.ratioPct, 0, 100);
  const quotePct = clamp(100 - ratio, 0, 100);
  $('invTokenBar').style.width = `${ratio.toFixed(2)}%`;
  $('invTargetMark').style.left = `${clamp(inv.targetPct, 0, 100).toFixed(2)}%`;
  const bar = $('invBar');
  bar.style.setProperty('--low', `${clamp(inv.targetPct - inv.maxDeviationPp, 0, 100).toFixed(1)}%`);
  bar.style.setProperty('--high', `${clamp(inv.targetPct + inv.maxDeviationPp, 0, 100).toFixed(1)}%`);
  bar.classList.toggle('guard-hit', !!(inv.blockBids || inv.blockAsks));
  $('invRatioTag').textContent = `${ratio.toFixed(1)}% TST`;
  $('invTokenPct').textContent = `${ratio.toFixed(1)}%`;
  $('invQuotePct').textContent = `${quotePct.toFixed(1)}%`;
  $('invBase').textContent = `${fmtNum(p.base, 2)} TST`;
  $('invQuote').textContent = `${fmtNum(p.quote, 2)} USDT`;
  $('invBaseValue').textContent = money(p.baseValue, 2);
  $('invAvgCost').textContent = fmtPrice(p.avgCost, 4);

  const shiftBps = ((state.bot.meta.reservation - state.market.fair) / state.market.fair) * 10000;
  $('invSkew').textContent = Math.abs(shiftBps) < 0.05 ? 'None' : `${shiftBps > 0 ? '+' : ''}${shiftBps.toFixed(1)} bps`;
}

// ------------------------------------------------------------------ Events

function renderEvents() {
  const list = $('eventList');
  const events = state.events || [];
  if (events.length === 0) {
    list.innerHTML = '<div class="event-empty">No events yet.</div>';
    return;
  }
  const scrollTop = list.scrollTop;
  const labels = { system: 'system', scenario: 'scenario', risk: 'risk', bot: 'bot', cleanup: 'cleanup', fill: 'fill' };
  list.innerHTML = events.slice(0, 40).map((e) => `<div class="event-item level-${esc(e.level)} type-${esc(e.type)}">
      <span class="event-dot"></span>
      <div>
        <p class="event-text">${esc(e.text)}</p>
        <span class="event-meta">${fmtTime(e.t, true)} · ${esc(labels[e.type] || e.type)}</span>
      </div>
    </div>`).join('');
  list.scrollTop = scrollTop;
}

// ------------------------------------------------------------------ Render all

function renderAll() {
  if (!state) return;
  renderTopbar();
  renderStats();
  renderScenarios();
  renderChartCard();
  renderBook();
  renderTape();
  renderPortfolio();
  renderBot();
  renderInventory();
  renderEvents();
  renderV1(state);
}

// ------------------------------------------------------------------ Toast + controls

function showToast(message, type = 'error') {
  const toast = $('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = `toast ${type}`;
  toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3400);
}

async function sendControl(payload) {
  if (pendingControl) return null;
  pendingControl = true;
  try {
    const res = await fetch('/api/control', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON error body */ }
    if (!res.ok || !data || data.ok === false) throw new Error((data && data.error) || `Request failed (${res.status})`);
    if (data.state) {
      state = data.state;
      lastStateAt = Date.now();
      setConnected(true);
      renderAll();
    }
    return data;
  } catch (err) {
    showToast(err && err.message ? err.message : 'Request failed');
    return null;
  } finally {
    pendingControl = false;
  }
}

// ------------------------------------------------------------------ Settings dialog

function fieldByName(name) {
  return $('settingsForm').elements.namedItem(name);
}

function openSettings() {
  if (!state) return;
  const p = state.bot.params;
  for (const name of SETTING_NUMBERS) {
    const el = fieldByName(name);
    if (!el) continue;
    const value = name === 'skewStrengthPct' ? Math.round((p.skewStrength ?? 0) * 100) : p[name.replace(/^cleanupEnabled$/, '')];
    el.value = String(value ?? '');
  }
  const cleanup = fieldByName('cleanupEnabled');
  if (cleanup) cleanup.checked = !!p.cleanupEnabled;
  const action = fieldByName('breakerAction');
  if (action) action.value = p.breakerAction === 'pause' ? 'pause' : 'widen';
  $('settingsDialog').showModal();
}

async function applySettings(event) {
  event.preventDefault();
  const current = (state && state.bot && state.bot.params) || {};
  const patch = {};
  for (const name of SETTING_NUMBERS) {
    const el = fieldByName(name);
    if (!el) continue;
    const raw = String(el.value ?? '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n)) {
      showToast(`Enter a valid number for “${name}”.`);
      if (el.focus) el.focus();
      return;
    }
    if (name === 'skewStrengthPct') patch.skewStrength = clamp(n / 100, 0, 1);
    else if (name === 'priceBandPct') {
      // Only send guarded band keys when they actually change (they require a client signature).
      if (n !== Number(current.priceBandPct)) patch.priceBandPct = n;
    } else patch[name] = n;
  }
  const cleanup = fieldByName('cleanupEnabled');
  if (cleanup) patch.cleanupEnabled = !!cleanup.checked;
  const action = fieldByName('breakerAction');
  if (action) {
    const next = action.value === 'pause' ? 'pause' : 'widen';
    if (next !== current.breakerAction) patch.breakerAction = next;
  }
  let bandSignature = null;
  try {
    bandSignature = await signPatch(patch);
  } catch (err) {
    showToast(err && err.message ? err.message : 'Could not sign the price-band change.');
    return;
  }
  const payload = { action: 'configure', config: patch };
  if (bandSignature) payload.bandSignature = bandSignature;
  const res = await sendControl(payload);
  if (res) {
    closeSettings();
    const changed = Array.isArray(res.changed) ? res.changed.length : 0;
    showToast(changed > 0
      ? `Applied ${changed} parameter change${changed === 1 ? '' : 's'}${bandSignature ? ' (price band signed)' : ''}.`
      : 'No parameter values changed.', 'ok');
  }
}

function closeSettings() {
  const dialog = $('settingsDialog');
  if (dialog && dialog.open) dialog.close();
}

// ------------------------------------------------------------------ Live stream + bindings

function connectStream() {
  if (source) source.close();
  source = new EventSource('/api/stream');
  source.addEventListener('state', (event) => {
    try {
      state = JSON.parse(event.data);
      lastStateAt = Date.now();
      setConnected(true);
      renderAll();
    } catch (err) {
      console.error('Failed to parse state event', err);
    }
  });
  source.onerror = () => setConnected(false);
}

async function refreshState() {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state = await res.json();
    lastStateAt = Date.now();
    setConnected(true);
    renderAll();
  } catch {
    setConnected(false);
  }
}

async function fallbackPoll() {
  if (pendingPoll || pendingControl) return;
  if (Date.now() - lastStateAt < 1500) return;
  pendingPoll = true;
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state = await res.json();
    lastStateAt = Date.now();
    setConnected(true);
    renderAll();
  } catch {
    setConnected(false);
  } finally {
    pendingPoll = false;
  }
}

function bindEvents() {
  // Simulation controls
  $('speedControl').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-speed]');
    if (!btn || !state) return;
    const speed = Number(btn.dataset.speed);
    if (speed === state.speed) return;
    sendControl({ action: 'speed', speed });
  });

  $('pauseSimBtn').addEventListener('click', () => {
    if (!state) return;
    sendControl({ action: 'pause-sim', paused: !!state.running });
  });

  $('resetBtn').addEventListener('click', async () => {
    if (pendingControl) return;
    const res = await sendControl({ action: 'reset' });
    if (res) {
      hoverIndex = null;
      tapeTab = 'fills';
      lastActionsKey = null;
      closeSettings();
      showToast(`Fresh session started · seed ${res.seed}`, 'ok');
    }
  });

  // Scenarios
  const intensity = $('intensityInput');
  intensity.addEventListener('input', () => { $('intensityOut').textContent = `${intensity.value}%`; });

  $('scenarioGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scenario]');
    if (!btn || !state || pendingControl) return;
    const id = btn.dataset.scenario;
    const level = clamp(Number(intensity.value) / 100, 0.5, 2);
    if (id === 'natural') {
      if (!state.scenario.active) return;
      sendControl({ action: 'cancel-scenario' });
    } else {
      sendControl({ action: 'scenario', name: id, intensity: level });
    }
  });

  $('scenarioGrid').addEventListener('change', async (e) => {
    const target = e.target;
    if (!target || target.id !== 'autoStressToggle') return;
    const wanted = target.checked;
    const res = await sendControl({ action: 'auto-stress', enabled: wanted });
    if (!res) target.checked = !!(state && state.scenario.autoStress);
  });

  // Bot controls (delegated; action buttons are re-rendered only when state changes)
  $('botActions').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-bot-action]');
    if (!btn || pendingControl) return;
    const action = btn.dataset.botAction;
    let payload;
    let toast = null;
    if (action === 'pause') payload = { action: 'bot-pause', paused: true };
    else if (action === 'resume') payload = { action: 'bot-pause', paused: false };
    else if (action === 'kill') { payload = { action: 'bot-kill' }; toast = 'Kill switch engaged — all MM quotes cancelled and latched.'; }
    else if (action === 'rearm') { payload = { action: 'bot-rearm' }; toast = 'Bot rearmed — guards re-evaluated.'; }
    else return;
    const res = await sendControl(payload);
    if (res && toast) showToast(toast, 'ok');
  });

  // Tape tabs
  $('tabFills').addEventListener('click', () => { tapeTab = 'fills'; if (state) renderTape(); });
  $('tabTrades').addEventListener('click', () => { tapeTab = 'trades'; if (state) renderTape(); });

  // Settings dialog
  $('openSettingsBtn').addEventListener('click', openSettings);
  $('settingsForm').addEventListener('submit', applySettings);
  $('cancelSettingsBtn').addEventListener('click', closeSettings);
  $('closeSettingsBtn').addEventListener('click', closeSettings);
  $('settingsDialog').addEventListener('click', (e) => { if (e.target === $('settingsDialog')) closeSettings(); });

  // Chart hover crosshair + tooltip
  const svg = $('priceChart');
  svg.addEventListener('pointermove', (e) => {
    if (!state || !chartMeta || !chartMeta.candles || chartMeta.candles.length === 0) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const viewX = ((e.clientX - rect.left) / rect.width) * 1000;
    const idx = chartMeta.indexAtX(viewX);
    if (idx !== hoverIndex) {
      hoverIndex = idx;
      chartMeta = renderPriceChart(svg, state, hoverIndex);
    }
    updateChartTooltip();
  });
  svg.addEventListener('pointerleave', () => {
    if (hoverIndex === null) return;
    hoverIndex = null;
    $('chartTooltip').hidden = true;
    if (state) chartMeta = renderPriceChart(svg, state, null);
  });
}

buildScenarioGrid();
initV1({ sendControl, showToast, openSettings });
initTestnet({ sendControl, showToast });
bindEvents();
connectStream();
refreshState();
setInterval(fallbackPoll, 1000);
