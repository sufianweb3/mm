// LadderLab V1 dashboard views: Bots, Reports, API keys, Settings + navigation.
// Zero dependencies, no inline handlers; all dynamic content is escaped.
import { signBandPatch, touchesBandKeys } from '/shared/bandSign.js';
import { renderTestnet } from '/testnet.js';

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
const signedBps = (v, d = 1) => {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return `<span class="${signClass(n)}">${n > 0 ? '+' : ''}${n.toFixed(d)} bps</span>`;
};
const clock = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-US', { hour12: false });
};

// ------------------------------------------------------------------ Small DOM helpers

let api = null;
let meta = null;
let metaPromise = null;
let currentView = 'overview';
let lastState = null;
const htmlCache = new Map();
const auditState = { entries: [], total: 0, lastFetch: 0, inFlight: false };

function setHtml(id, html) {
  const el = $(id);
  if (!el) return;
  if (htmlCache.get(id) === html) return;
  htmlCache.set(id, html);
  el.innerHTML = html;
}

function setText(id, text) {
  const el = $(id);
  if (el && el.textContent !== text) el.textContent = text;
}

function badge(id, text, tone) {
  const el = $(id);
  if (!el) return;
  if (el.textContent !== text) el.textContent = text;
  const cls = `mini-badge ${tone}`;
  if (el.className !== cls) el.className = cls;
}

function kvRows(pairs) {
  return pairs.map(([k, v]) => `<div class="kv-row"><span>${esc(k)}</span><b>${v}</b></div>`).join('');
}

function syncCheck(id, checked) {
  const el = $(id);
  if (!el) return;
  if (document.activeElement === el) return;
  const next = !!checked;
  if (el.checked !== next) el.checked = next;
}

function syncValue(id, value) {
  const el = $(id);
  if (!el || document.activeElement === el) return;
  const next = String(value ?? '');
  if (el.value !== next) el.value = next;
}

function toggleBtn(key, on) {
  for (const btn of document.querySelectorAll(`[data-toggle-config="${key}"]`)) {
    const label = on ? 'Disable' : 'Enable';
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.toggle('is-on', !!on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
}

function toast(message, type = 'ok') {
  if (api && api.showToast) api.showToast(message, type);
}

async function control(payload) {
  if (!api || !api.sendControl) return null;
  return api.sendControl(payload);
}

async function signedControl(payload, patch) {
  try {
    const signature = await signPatch(patch);
    const body = signature ? { ...payload, bandSignature: signature } : { ...payload };
    return await control(body);
  } catch (err) {
    toast(err && err.message ? err.message : 'Could not sign the band change');
    return null;
  }
}

// ------------------------------------------------------------------ Meta + signing

async function ensureMeta() {
  if (meta) return meta;
  if (!metaPromise) {
    metaPromise = fetch('/api/meta', { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error(`Meta request failed (${res.status})`);
        return res.json();
      })
      .then((data) => {
        meta = data;
        buildTemplates();
        if (lastState) renderV1(lastState);
        return data;
      })
      .finally(() => { metaPromise = null; });
  }
  return metaPromise;
}

/** Sign a config patch that touches price-band keys (/api/meta bandAuth). Returns null for other patches. */
export async function signPatch(patch) {
  if (!touchesBandKeys(patch)) return null;
  const m = await ensureMeta();
  return signBandPatch(patch, m.bandAuth);
}

// ------------------------------------------------------------------ Navigation

function setView(name) {
  const panel = name === 'market' || name === 'inventory' ? 'overview' : name;
  for (const btn of document.querySelectorAll('#mainNav [data-view]')) {
    const on = btn.dataset.view === name;
    btn.classList.toggle('active', on);
    if (on) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
  for (const p of document.querySelectorAll('[data-view-panel]')) {
    p.hidden = p.dataset.viewPanel !== panel;
  }
  currentView = panel;
  document.dispatchEvent(new CustomEvent('ladderlab:view', { detail: { view: panel } }));
  if (panel === 'reports') refreshAudit(true);
  if (name === 'market' || name === 'inventory') {
    const anchor = $(name === 'market' ? 'marketAnchor' : 'inventoryAnchor');
    if (anchor && anchor.scrollIntoView) anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (typeof window !== 'undefined' && window.scrollTo) {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

// ------------------------------------------------------------------ Bots view

const TWAP_TONE = { running: 'ok', paused: 'warn', completed: 'ok', cancelled: 'off', expired: 'warn' };
const ACTION_LABEL = { halt: 'Halt quoting', widen: 'Widen defensively', one_sided: 'One-sided (risk-reducing only)' };

function syncTwapSideFields() {
  const sideEl = $('twapSide');
  if (!sideEl) return;
  const buy = sideEl.value === 'buy';
  const qtyWrap = $('twapQtyWrap');
  const quoteWrap = $('twapQuoteWrap');
  if (qtyWrap) qtyWrap.hidden = buy;
  if (quoteWrap) quoteWrap.hidden = !buy;
  const hint = $('twapHint');
  if (hint) {
    hint.textContent = buy
      ? 'Buy: total USDT · max price · daily cap · passive child only (matched by external sellers).'
      : 'Sell: qty TST · min price · daily cap · pause if price drops from arrival · passive child only.';
  }
  const drop = $('twapPauseDrop');
  if (drop) drop.disabled = buy;
}

function prefillTwap(ticket) {
  if (!ticket) return;
  setView('bots');
  const sideEl = $('twapSide');
  if (sideEl) sideEl.value = ticket.side === 'buy' ? 'buy' : 'sell';
  syncTwapSideFields();
  if (ticket.side === 'buy') syncValue('twapQuote', ticket.totalQuote ?? '');
  else syncValue('twapQty', ticket.totalQty ?? '');
  if (ticket.durationMs) syncValue('twapDurationSec', Math.max(2, Math.round(Number(ticket.durationMs) / 1000)));
  if (ticket.maxVolumePct !== undefined) syncValue('twapMaxVolumePct', ticket.maxVolumePct);
  if (ticket.limitPrice !== undefined) syncValue('twapLimitPrice', ticket.limitPrice ?? '');
  if (ticket.dailyCap !== undefined) syncValue('twapDailyCap', ticket.dailyCap);
  if (ticket.pauseOnDropPct !== undefined && ticket.side !== 'buy') syncValue('twapPauseDrop', ticket.pauseOnDropPct);
  if (ticket.label !== undefined) syncValue('twapLabel', ticket.label);
  const form = $('twapForm');
  if (form && form.scrollIntoView) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  toast(`TWAP ticket pre-filled from template: ${ticket.label || ticket.side}. Review and start when ready.`, 'ok');
}

function renderOverlays(state) {
  const p = state.bot.params;
  const metaBot = state.bot.meta || {};
  const m = state.metrics || {};

  // Depth shaper
  const ds = metaBot.depthShaper || {};
  const depthOn = !!p.depthShaperEnabled;
  badge('ovDepthBadge', depthOn ? (ds.active ? 'ACTIVE' : 'ON') : 'OFF', depthOn ? 'ok' : 'off');
  const d1 = m.depthBands?.p1?.total?.own ?? 0;
  const d2 = m.depthBands?.p2?.total?.own ?? 0;
  const d5 = m.depthBands?.p5?.total?.own ?? 0;
  setHtml('ovDepthKv', kvRows([
    ['Targets ±1 / 2 / 5%', `$${fmtNum(p.depthTarget1Pct, 0)} · $${fmtNum(p.depthTarget2Pct, 0)} · $${fmtNum(p.depthTarget5Pct, 0)}`],
    ['Own depth now', `$${fmtNum(d1, 0)} · $${fmtNum(d2, 0)} · $${fmtNum(d5, 0)}`],
    ['Side split / max ×', `${p.depthSideRatioPct}% bid · ×${p.depthMaxSizeMult}`],
    ['Size multipliers', `bid ×${fmtNum(ds.multBid ?? 1, 2)} · ask ×${fmtNum(ds.multAsk ?? 1, 2)}`],
  ]));
  toggleBtn('depthShaperEnabled', depthOn);

  // Reference price sync
  const ref = state.reference || {};
  const rref = state.risk.reference || {};
  let refBadge = 'OFF';
  let refTone = 'off';
  if (p.referenceSyncEnabled) {
    if (rref.guardActive) { refBadge = 'GUARD HALT'; refTone = 'danger'; }
    else if (ref.stale) { refBadge = 'STALE'; refTone = 'warn'; }
    else { refBadge = 'SYNCED'; refTone = 'ok'; }
  }
  badge('ovRefBadge', refBadge, refTone);
  setHtml('ovRefKv', kvRows([
    ['Reference index', `$${fmtPrice(ref.price)}`],
    ['Ladder vs index', signedBps(ref.deviationBps, 1)],
    ['Follow / noise', `${p.referenceFollowSpeedPct}%/tick · ±${p.referenceNoiseBps} bps`],
    ['Stale timeout', `${(Number(p.referenceStaleMs) / 1000).toFixed(1)}s · age ${(Number(ref.ageMs || 0) / 1000).toFixed(1)}s`],
    ['Max deviation', `±${p.referenceMaxDeviationBps} bps${rref.guardActive && rref.reasons?.length ? ` · ${esc(rref.reasons[0])}` : ''}`],
  ]));
  toggleBtn('referenceSyncEnabled', !!p.referenceSyncEnabled);

  // Exchange KPI controller
  const k = state.kpi || {};
  const ctrl = k.controller || {};
  const kpiTone = { green: 'ok', amber: 'warn', red: 'danger' }[k.overall] || 'warn';
  const kpiWord = { green: 'PASS', amber: 'WATCH', red: 'BREACH' }[k.overall] || 'WATCH';
  badge('ovKpiBadge', p.kpiControllerEnabled ? kpiWord : 'OFF', p.kpiControllerEnabled ? kpiTone : 'off');
  const chip = $('botsKpiChip');
  if (chip) {
    chip.textContent = `KPI ${kpiWord}`;
    chip.className = `kpi-chip ${kpiTone}`;
  }
  const ruleVal = (key, fmt) => {
    const r = k.rules?.[key];
    if (!r) return '—';
    const tone = { green: 'pos', amber: 'warn', red: 'neg' }[r.status] || '';
    return `<span class="${tone}">${fmt(r.value)} / ${fmt(r.limit)}</span>`;
  };
  setHtml('ovKpiKv', kvRows([
    ['Spread rule', ruleVal('spread', (v) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(1)} bps`))],
    ['Depth ±2% floor', ruleVal('depth', (v) => compactUsd(v))],
    ['24h volume floor', ruleVal('volume', (v) => compactUsd(v))],
    ['Controller', ctrl.enabled
      ? (ctrl.active ? `active · spread ×${fmtNum(ctrl.spreadTightenMult, 2)} · size ×${fmtNum(ctrl.sizeBoostMult, 2)}` : 'enabled · within guardrails')
      : 'off'],
  ]));
  toggleBtn('kpiControllerEnabled', !!p.kpiControllerEnabled);

  // Price band
  const band = state.risk.band || {};
  badge('ovBandBadge', band.outside ? 'BREACHED' : 'INSIDE', band.outside ? 'danger' : 'ok');
  setHtml('ovBandKv', kvRows([
    ['Floor / ceiling', `${fmtPrice(band.floor)} – ${fmtPrice(band.ceiling)}`],
    ['Band width', `±${band.bandPct}% around anchor ${fmtPrice(state.risk.anchor)}`],
    ['Outside-band action', esc(ACTION_LABEL[band.action || p.bandAction] || band.action || p.bandAction)],
    ['Distance', `${fmtNum(band.distanceToFloorPct, 1)}% to floor · ${fmtNum(band.distanceToCeilingPct, 1)}% to ceiling`],
  ]));
  const sel = $('bandActionQuick');
  if (sel && document.activeElement !== sel) {
    const want = p.bandAction || 'halt';
    if (sel.value !== want) sel.value = want;
  }
}

function renderTwap(state) {
  const twap = state.twap || { active: 0, jobs: [], day: 1, buyDailyUsedQuote: 0, sellDailyUsedQuote: 0 };
  const jobs = twap.jobs || [];
  setText('twapSummary', `${twap.active} active · day ${twap.day} · buy $${fmtNum(twap.buyDailyUsedQuote)} / sell $${fmtNum(twap.sellDailyUsedQuote)} used today`);
  if (jobs.length === 0) {
    setHtml('twapJobs', '<div class="empty-cell">No TWAP jobs yet. Sell: TST quantity, limit price, daily cap and pause-on-drop. Buy: USDT notional, max price and daily cap. Children are passive post-only orders filled only by external taker flow.</div>');
    return;
  }
  const slip = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))
    ? '—'
    : `<span class="${signClass(v)}">${v > 0 ? '+' : ''}${Number(v).toFixed(1)} bps</span>`);
  const html = jobs.map((j) => {
    const active = j.status === 'running' || j.status === 'paused';
    const target = j.side === 'sell' ? `${fmtNum(j.totalQty, 0)} TST` : `$${fmtNum(j.totalQuote, 0)}`;
    const done = j.side === 'sell' ? `${fmtNum(j.filledQty, 2)} TST` : `$${fmtNum(j.filledQuote, 2)}`;
    const tone = TWAP_TONE[j.status] || 'off';
    const child = j.child ? `${fmtNum(j.child.qty, 2)} @ ${fmtPrice(j.child.price)}` : '—';
    const note = j.childReason || j.reason || '';
    const slipArr = j.slippage?.arrivalBps;
    const slipVwap = j.slippage?.vwapBps;
    const pct = clamp(Number(j.progressPct) || 0, 0, 100);
    return `<article class="twap-job status-${esc(j.status)}">
      <div class="twap-job-head">
        <div class="twap-job-title">
          <span class="side-badge ${j.side === 'buy' ? 'buy' : 'sell'}">${j.side === 'buy' ? 'BUY' : 'SELL'}</span>
          <b>#${j.id} ${esc(j.label)}</b>
          <span class="mini-badge ${tone}">${esc(String(j.status).toUpperCase())}</span>
          ${j.limitPrice !== null && j.limitPrice !== undefined ? `<span class="muted-tag">limit ${fmtPrice(j.limitPrice)}</span>` : ''}
        </div>
        <div class="twap-job-actions">
          <span class="muted-tag">${fmtTime(j.elapsedMs)} / ${fmtTime(j.durationMs)}</span>
          ${active ? `<button type="button" class="btn btn-ghost btn-tiny" data-twap-cancel="${j.id}">Cancel job</button>` : ''}
        </div>
      </div>
      <div class="twap-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct.toFixed(1)}"><i style="width:${pct.toFixed(1)}%"></i></div>
      <div class="twap-job-grid">
        <div><span>Filled / target</span><b>${done} / ${target} <em>${fmtNum(j.progressPct, 1)}%</em></b></div>
        <div><span>Avg fill</span><b>${j.avgFillPrice === null || j.avgFillPrice === undefined ? '—' : fmtPrice(j.avgFillPrice)}</b></div>
        <div><span>Slippage vs arrival</span><b>${slip(slipArr)}</b></div>
        <div><span>Slippage vs market VWAP</span><b>${slip(slipVwap)}</b></div>
        <div><span>Participation</span><b>${fmtNum(j.participationPct, 1)}% <em>cap ≤ ${j.maxVolumePct}%</em></b></div>
        <div><span>Daily used / cap</span><b>$${fmtNum(j.dailyUsedQuote, 2)}${j.dailyCap > 0 ? ` / $${fmtNum(j.dailyCap, 0)}` : ' · no cap'}</b></div>
        <div><span>Passive child</span><b>${child}</b></div>
        <div><span>Arrival / market VWAP</span><b>${fmtPrice(j.arrivalPrice)} / ${j.slippage?.marketVwap === null || j.slippage?.marketVwap === undefined ? '—' : fmtPrice(j.slippage.marketVwap)}</b></div>
      </div>
      ${note ? `<div class="twap-note">${esc(note)}</div>` : ''}
    </article>`;
  }).join('');
  setHtml('twapJobs', html);
}

function renderKillSwitch(state) {
  const ks = state.risk.killSwitch || { scopes: {}, active: [] };
  const active = Array.isArray(ks.active) ? ks.active : [];
  for (const btn of document.querySelectorAll('#killMatrix [data-kill-scope]')) {
    const scope = btn.dataset.killScope;
    const on = !!ks.scopes?.[scope];
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const label = btn.querySelector('i');
    if (label && label.textContent !== (on ? 'REARM' : 'KILL')) label.textContent = on ? 'REARM' : 'KILL';
  }
  badge('killBadge', active.length ? `LOCKED · ${active.join(' + ').toUpperCase()}` : 'ARMED', active.length ? 'danger' : 'ok');
  setText('killHint', active.length
    ? `Latched at ${active.join(', ')} — cancel-all already executed. Click a latched scope or “Rearm all scopes” to clear.`
    : 'Cancel-all first, then latched. Rearm is always an explicit action.');
}

function renderWatchdog(state) {
  const wd = state.watchdog || {};
  const dg = state.risk.dataGuard || {};
  const rref = state.risk.reference || {};
  const feed = state.feed || {};
  let wBadge = 'HEALTHY';
  let wTone = 'ok';
  if (wd.triggered) { wBadge = 'TRIGGERED'; wTone = 'danger'; }
  else if (wd.fault) { wBadge = 'HEARTBEAT WITHHELD'; wTone = 'danger'; }
  else if (dg.active) { wBadge = 'DATA GUARD HALT'; wTone = 'warn'; }
  else if (rref.enabled && rref.guardActive) { wBadge = 'REFERENCE GUARD'; wTone = 'warn'; }
  badge('watchdogBadge', wBadge, wTone);

  const dd = state.risk.drawdown || {};
  const last = wd.lastAction;
  setHtml('watchdogKv', kvRows([
    ['Watchdog host', esc(wd.host || 'watchdog-sim')],
    ['Heartbeat', `${fmtNum(wd.ageMs, 0)} ms ago · ${wd.beats ?? 0} beats · timeout ${(Number(wd.timeoutMs) / 1000).toFixed(1)}s`],
    ['Watchdog state', wd.triggered
      ? `<span class="neg">TRIGGERED ${clock(wd.triggeredAt)}</span> · ${esc(wd.triggeredReason || '')}`
      : wd.fault ? '<span class="neg">HEARTBEATS WITHHELD (drill)</span>' : '<span class="pos">ARMED · monitoring</span>'],
    ['Last cancel-all', last ? `${last.cancelled} orders at ${clock(last.at)}` : '—'],
    ['Data guard', dg.active
      ? `<span class="neg">HALTED</span> · ${esc((dg.reasons || []).join('; '))}`
      : `<span class="pos">CLEAR</span> · WS ${dg.wsConnected === false ? 'down' : 'up'} · book age ${fmtNum(dg.bookAgeMs, 0)}ms / ${fmtNum(dg.staleMs, 0)}ms · skew ${fmtNum(dg.clockSkewMs, 0)}ms`],
    ['Reference guard', !rref.enabled
      ? 'off (reference sync disabled)'
      : rref.guardActive
        ? `<span class="neg">HALTED</span> · ${esc((rref.reasons || []).join('; '))}`
        : `<span class="pos">CLEAR</span> · age ${fmtNum(rref.ageMs, 0)}ms · dev ${fmtNum(rref.deviationBps, 1)} bps`],
    ['Daily drawdown', dd.latched
      ? `<span class="neg">LATCHED</span> · -${fmtNum(dd.drawdownPct, 2)}% (limit ${fmtNum(dd.limitPct, 1)}%) — rearm to resume`
      : `${fmtNum(dd.drawdownPct, 2)}% / limit ${fmtNum(dd.limitPct, 1)}%`],
  ]));

  syncCheck('faultWsDown', feed.wsDown);
  syncCheck('faultStaleBook', feed.staleBook);
  syncCheck('faultStaleReference', feed.staleReference);
  syncValue('faultClockSkew', String(Number(feed.clockSkewMs) || 0));
}

function buildTemplates() {
  const grid = $('templateGrid');
  if (!grid || !meta || !Array.isArray(meta.templates)) return;
  grid.innerHTML = meta.templates.map((t) => `<article class="template-card" data-template="${esc(t.id)}">
    <div class="template-top">
      <span class="tpl-icon" aria-hidden="true">${esc(t.icon || '◆')}</span>
      <div><h3>${esc(t.name)}</h3><span class="tpl-tagline">${esc(t.tagline || '')}</span></div>
    </div>
    <p class="tpl-desc">${esc(t.description || '')}</p>
    <div class="tpl-foot">
      <span class="tpl-meta">${Object.keys(t.changes || {}).length} parameters${t.twap ? ' · pre-fills TWAP ticket' : ''}</span>
      <button type="button" class="btn btn-soft btn-small" data-apply-template="${esc(t.id)}">Apply template</button>
    </div>
  </article>`).join('');
}

function renderBots(state) {
  renderOverlays(state);
  renderTwap(state);
  renderKillSwitch(state);
  renderWatchdog(state);
}

// ------------------------------------------------------------------ Reports view

function renderReports(state) {
  const m = state.metrics || {};
  const pf = state.portfolio || {};
  const k = state.kpi || {};
  const r = state.risk || {};
  const ref = state.reference || {};
  const bands = m.depthBands || {};
  const att = m.pnlAttribution || pf.pnlAttribution || {};
  const flow = m.netFlow || {};
  const vol = m.volume24h || {};
  const parity = m.crossVenueParity || {};
  const dd = r.drawdown || {};
  const dg = r.dataGuard || {};
  const ks = r.killSwitch || {};
  const bandTotal = (key) => bands[key]?.total || { total: 0, own: 0, external: 0, ownSharePct: 0 };

  setText('reportCoverage', `sim ${fmtTime(state.session.t)} · ${m.samples} samples · seed ${state.session.seed}`);
  const kpiTone = { green: 'pos', amber: 'warn', red: 'neg' }[k.overall] || '';
  setHtml('reportKpi', kvRows([
    ['Exchange KPI', `<span class="${kpiTone}">${esc(String(k.overall || 'amber').toUpperCase())}</span> · spread ${esc(k.status?.spread || '—')} · depth ${esc(k.status?.depth || '—')} · volume ${esc(k.status?.volume || '—')}`],
    ['Quote uptime (both sides)', `${fmtNum(m.quoteUptimePct, 2)}%`],
    ['Spread SLA uptime', `<span class="${Number(m.spreadUptimePct) >= 95 ? 'pos' : Number(m.spreadUptimePct) >= 80 ? 'warn' : 'neg'}">${fmtNum(m.spreadUptimePct, 2)}%</span> · quoted spread ≤ ${esc(m.spreadSlaBps)} bps`],
    ['Quoted spread now', m.quoteSpreadBps === null || m.quoteSpreadBps === undefined ? '—' : `${fmtNum(m.quoteSpreadBps, 1)} bps · bid ${fmtPrice(m.ownBid)} / ask ${fmtPrice(m.ownAsk)}`],
    ['Own depth ±2%', `$${fmtNum(m.depth2Pct?.total, 0)} (${compactUsd(m.depth2Pct?.total)})`],
    ['24h volume', `$${fmtNum(vol.totalQuote, 0)} · own $${fmtNum(vol.ownQuote, 0)} (${fmtNum(vol.ownSharePct, 2)}% share)`],
    ['Session fills', `${m.fills?.total ?? 0} · base ${m.fills?.base ?? 0} · cleanup ${m.fills?.cleanup ?? 0} · TWAP ${m.fills?.twap ?? 0}`],
  ]));
  setHtml('reportPnl', kvRows([
    ['Spread capture (edge vs fair)', `<span class="${signClass(att.spreadCapture)}">${signedMoney(att.spreadCapture)}</span>`],
    ['Fees', `<span class="${signClass(att.fees)}">${signedMoney(att.fees)}</span>`],
    ['Inventory MTM', `<span class="${signClass(att.inventoryMtm)}">${signedMoney(att.inventoryMtm)}</span>`],
    ['Net PnL (attributed)', `<span class="${signClass(att.total)}">${signedMoney(att.total)}</span>`],
    ['Realized / unrealized', `${signedMoney(pf.realizedPnl)} / ${signedMoney(pf.unrealizedPnl)}`],
    ['Equity / fees paid', `${money(pf.equity)} · fees $${fmtNum(pf.feesPaid)}`],
  ]));
  const depthRow = (label, key) => {
    const t = bandTotal(key);
    return `<tr><td><b>${label}</b></td><td>$${fmtNum(t.total, 0)}</td><td>$${fmtNum(t.own, 0)}</td><td>${fmtNum(t.ownSharePct, 2)}%</td><td>$${fmtNum(t.external, 0)}</td><td>$${fmtNum(bands[key]?.bid?.own, 0)} / $${fmtNum(bands[key]?.ask?.own, 0)}</td></tr>`;
  };
  setHtml('reportDepth', `<table class="data-table">
    <thead><tr><th>Band</th><th>Total depth</th><th>Own depth</th><th>Own share</th><th>External</th><th>Own bid / ask</th></tr></thead>
    <tbody>${depthRow('±1%', 'p1')}${depthRow('±2%', 'p2')}${depthRow('±5%', 'p5')}</tbody></table>`);
  setHtml('reportFlow', kvRows([
    ['Net tokens bought', `<span class="${signClass(flow.netTokensBought)}">${flow.netTokensBought > 0 ? '+' : ''}${fmtNum(flow.netTokensBought, 2)} TST</span>`],
    ['Bought / sold', `${fmtNum(flow.boughtQty, 2)} / ${fmtNum(flow.soldQty, 2)} TST`],
    ['TWAP buy', `${fmtNum(flow.twapBuyQty, 2)} TST · $${fmtNum(flow.twapBuyQuote)}`],
    ['TWAP sell', `${fmtNum(flow.twapSellQty, 2)} TST · $${fmtNum(flow.twapSellQuote)}`],
    ['24h volume / own share', `$${fmtNum(vol.totalQuote, 0)} / ${fmtNum(vol.ownSharePct, 2)}% · ${vol.trades ?? 0} prints`],
    ['Cumulative volume / trades', `$${fmtNum(m.totalVolumeQuote, 0)} · ${m.totalTrades ?? 0} prints`],
  ]));
  setHtml('reportRef', kvRows([
    ['Reference price (3-source index)', `$${fmtPrice(ref.price)} · age ${fmtNum(ref.ageMs, 0)}ms ${ref.stale ? '<span class="neg">STALE</span>' : ''}`],
    ['Price vs reference', `${signedBps(ref.deviationBps, 1)} · guard ±${esc(ref.maxDeviationBps)} bps · ${r.reference?.guardActive ? '<span class="neg">GUARD HALT</span>' : '<span class="pos">within guard</span>'}`],
    ['Cross-venue parity', `${esc(parity.primaryVenues ?? 1)} venue vs ${esc(parity.referenceSources ?? 3)} reference sources · gap ${signedBps(parity.gapBps, 1)}`],
    ['Market data guard', dg.active ? `<span class="neg">HALTED</span> · ${esc((dg.reasons || []).join('; '))}` : '<span class="pos">CLEAR</span>'],
    ['Feed health', `WS ${dg.wsConnected === false ? 'DOWN' : 'up'} · book age ${fmtNum(dg.bookAgeMs, 0)}ms · clock skew ${fmtNum(dg.clockSkewMs, 0)}ms`],
    ['Daily drawdown', dd.latched ? `<span class="neg">LATCHED</span> · -${fmtNum(dd.drawdownPct, 2)}%` : `${fmtNum(dd.drawdownPct, 2)}% / ${fmtNum(dd.limitPct, 1)}%`],
    ['Kill switch', ks.active?.length ? `<span class="neg">LOCKED</span> · ${esc(ks.active.join(', '))}` : '<span class="pos">ARMED</span>'],
  ]));

  const jobs = state.twap?.jobs || [];
  if (jobs.length === 0) {
    setHtml('reportTwap', '<div class="empty-cell">No TWAP jobs in this session. Start one from Bots → TWAP / VWAP execution.</div>');
  } else {
    const slipCell = (v) => (v === null || v === undefined ? '—' : `<span class="${signClass(v)}">${v > 0 ? '+' : ''}${Number(v).toFixed(1)} bps</span>`);
    const rows = jobs.map((j) => `<tr>
      <td>#${j.id}</td>
      <td><span class="side-badge ${j.side === 'buy' ? 'buy' : 'sell'}">${j.side === 'buy' ? 'BUY' : 'SELL'}</span></td>
      <td><span class="mini-badge ${TWAP_TONE[j.status] || 'off'}">${esc(String(j.status).toUpperCase())}</span></td>
      <td>${j.side === 'sell' ? `${fmtNum(j.filledQty, 2)} / ${fmtNum(j.totalQty, 0)} TST` : `$${fmtNum(j.filledQuote, 2)} / $${fmtNum(j.totalQuote, 0)}`}</td>
      <td>${j.avgFillPrice === null || j.avgFillPrice === undefined ? '—' : fmtPrice(j.avgFillPrice)}</td>
      <td>${slipCell(j.slippage?.arrivalBps)}</td>
      <td>${slipCell(j.slippage?.vwapBps)}</td>
      <td>${fmtNum(j.participationPct, 1)}%</td>
      <td>$${fmtNum(j.dailyUsedQuote)}</td>
    </tr>`).join('');
    setHtml('reportTwap', `<table class="data-table"><thead><tr><th>Job</th><th>Side</th><th>Status</th><th>Filled / target</th><th>Avg fill</th><th>vs arrival</th><th>vs VWAP</th><th>Participation</th><th>Daily used</th></tr></thead><tbody>${rows}</tbody></table>`);
  }
}

function changesText(e) {
  const parts = [];
  if (e.before !== null && e.before !== undefined) parts.push(`before ${typeof e.before === 'string' ? e.before : JSON.stringify(e.before)}`);
  if (e.after !== null && e.after !== undefined) parts.push(`after ${typeof e.after === 'string' ? e.after : JSON.stringify(e.after)}`);
  const s = parts.join(' → ');
  return s.length > 200 ? `${s.slice(0, 197)}…` : s;
}

function renderAudit() {
  const el = $('reportAudit');
  if (!el) return;
  const data = auditState.entries;
  if (!data.length) {
    const filterEl = $('auditFilter');
    el.innerHTML = `<div class="empty-cell">No audit entries${filterEl && filterEl.value ? ` for “${esc(filterEl.value)}”` : ''} yet.</div>`;
    return;
  }
  const rows = data.map((e) => {
    const detail = typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail || '');
    const changes = changesText(e);
    return `<tr>
      <td class="mono">${e.id}</td>
      <td class="mono">${fmtTime(e.t, true)}</td>
      <td>${esc(e.actor)}</td>
      <td><span class="audit-action">${esc(e.action)}</span></td>
      <td>${esc(e.target)}</td>
      <td title="${esc(detail)}">${esc(detail.length > 90 ? `${detail.slice(0, 87)}…` : detail)}</td>
      <td class="audit-changes" title="${esc(changes)}">${esc(changes || '—')}</td>
    </tr>`;
  }).join('');
  el.innerHTML = `<table class="data-table audit-table">
    <thead><tr><th>#</th><th>Sim time</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail</th><th>Before → after</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

async function refreshAudit(force = false) {
  if (currentView !== 'reports') return;
  if (auditState.inFlight) return;
  if (!force && Date.now() - auditState.lastFetch < 1800) return;
  const filterEl = $('auditFilter');
  const filter = filterEl ? filterEl.value : '';
  const type = filter === 'risk' ? 'bot' : filter;
  auditState.inFlight = true;
  try {
    const res = await fetch(`/api/audit?limit=120${type ? `&type=${encodeURIComponent(type)}` : ''}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    auditState.entries = Array.isArray(data.entries) ? data.entries : [];
    auditState.total = data.total ?? auditState.entries.length;
    auditState.lastFetch = Date.now();
    renderAudit();
  } catch (err) {
    const el = $('reportAudit');
    if (el) el.innerHTML = `<div class="empty-cell">Audit log unavailable: ${esc(err && err.message ? err.message : 'fetch failed')}</div>`;
  } finally {
    auditState.inFlight = false;
  }
}

// ------------------------------------------------------------------ API keys view

const KEY_TONE = { active: 'ok', pending_ip: 'warn', pending_test: 'warn', revoked: 'off' };
const KEY_LABEL = { active: 'ACTIVE', pending_ip: 'PENDING IP', pending_test: 'PENDING TEST', revoked: 'REVOKED' };

function renderKeys(state) {
  const platform = state.platform || {};
  const keys = platform.keys || [];
  const summary = platform.keysSummary || { total: 0, active: 0, pending: 0, revoked: 0 };
  setHtml('keysSummary', [
    ['Keys in vault', `${summary.total}`],
    ['Active (trade-only)', `${summary.active}`],
    ['Pending onboarding', `${summary.pending}`],
    ['Revoked', `${summary.revoked}`],
    ['KMS master key', 'local-kms-sim/master-v1'],
  ].map(([k, v]) => `<div class="kv-cell"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join(''));
  setText('vaultTag', `${keys.length} key${keys.length === 1 ? '' : 's'} · AES-256-GCM envelope`);
  const egress = platform.egressIps || [];
  setHtml('egressIps', egress.map((e) => `<span class="egress-chip"><b>${esc(e.ip)}</b><span>${esc(e.role)}</span></span>`).join('')
    + (keys.length ? '' : '<span class="form-hint">Whitelist both static egress IPs to pass onboarding.</span>'));

  const navBadge = $('navKeyBadge');
  if (navBadge) {
    const count = (summary.active || 0) + (summary.pending || 0);
    navBadge.hidden = count === 0;
    navBadge.textContent = String(count);
  }
  const testIp = $('keyTestIp');
  if (testIp && egress.length && testIp.options.length === 0) {
    testIp.innerHTML = egress.map((e) => `<option value="${esc(e.ip)}">${esc(e.ip)} · ${esc(e.role)}</option>`).join('');
  }

  if (keys.length === 0) {
    setHtml('keyList', '<div class="empty-cell">No keys yet. Add a simulated trade-only key on the left — withdrawal/transfer permissions and missing IPs are rejected before storage.</div>');
    return;
  }
  const html = keys.map((k) => {
    const revoked = k.status === 'revoked';
    const tone = KEY_TONE[k.status] || 'warn';
    const canTest = !revoked;
    const actions = revoked
      ? '<span class="form-hint">No further use allowed</span>'
      : `<button type="button" class="btn btn-soft btn-tiny" data-key-action="test" data-key-id="${k.id}" title="Signed test request from the selected IP">Test</button>
         <button type="button" class="btn btn-ghost btn-tiny" data-key-action="rotate" data-key-id="${k.id}" title="New data key + sealed secret; signed test required again">Rotate</button>
         <button type="button" class="btn btn-danger btn-tiny" data-key-action="revoke" data-key-id="${k.id}">Revoke</button>`;
    const check = k.lastCheckResult ? ` · ${esc(k.lastCheckResult)}${k.lastTestIp ? ` (${esc(k.lastTestIp)})` : ''}` : '';
    return `<article class="key-item${revoked ? ' revoked' : ''}">
      <div class="key-main">
        <div class="key-title"><b class="key-prefix">${esc(k.prefix)}</b><span>${esc(k.label)}</span><span class="muted-tag">${esc(k.venue || 'Simulated venue')} · v${k.version}</span></div>
        <div class="key-meta">permissions ${esc((k.permissions || []).join(' + '))} · IPs ${esc((k.whitelistedIps || []).join(', '))} · ${esc(k.encryption?.alg || 'AES-256-GCM envelope')} · ${esc(k.encryption?.kmsKeyId || 'local-kms-sim/master-v1')}</div>
        <div class="key-status"><span class="mini-badge ${tone}">${esc(KEY_LABEL[k.status] || k.status)}</span><span class="key-reason">${esc(k.statusReason || '')}${check}</span></div>
      </div>
      <div class="key-actions">${canTest ? '' : ''}${actions}</div>
    </article>`;
  }).join('');
  setHtml('keyList', html);
}

// ------------------------------------------------------------------ Settings view

const ALERT_LEVEL_TONE = { info: 'info', warn: 'warn', danger: 'danger' };

function renderSettings(state) {
  const platform = state.platform || {};
  const settings = platform.settings || { routing: {} };
  const routing = settings.routing || {};
  const alerts = platform.alerts || [];
  const billing = platform.billing || { plans: [], invoices: [] };
  const affiliate = platform.affiliate || { commissions: [], ratePct: 20 };

  // Alert settings
  syncCheck('alertLinked', settings.telegramLinked);
  syncValue('alertChatId', settings.chatId || '');
  syncCheck('routeRisk', routing.risk);
  syncCheck('routeFills', routing.fills);
  syncCheck('routeDigest', routing.digest);
  syncCheck('routeKeyEvents', routing.keyEvents);
  syncCheck('routeReports', routing.reports);
  badge('telegramBadge', settings.telegramLinked ? 'LINKED' : 'UNLINKED', settings.telegramLinked ? 'ok' : 'off');
  setText('alertUnreadHint', `${platform.unreadAlerts ?? 0} unread · ${platform.alertCount ?? alerts.length} total · outbox is local only`);
  const navAlert = $('navAlertBadge');
  if (navAlert) {
    const unread = platform.unreadAlerts ?? 0;
    navAlert.hidden = unread === 0;
    navAlert.textContent = String(unread);
  }

  if (alerts.length === 0) {
    setHtml('alertList', '<div class="empty-cell">No alerts yet. Risk events, key lifecycle changes, billing events, commands and digests will appear here.</div>');
  } else {
    const html = alerts.map((a) => `<article class="alert-item level-${esc(a.level)}${a.read ? '' : ' unread'}">
      <div class="alert-head">
        <span class="alert-kind">${esc(a.kind)}</span>
        <span class="mini-badge ${ALERT_LEVEL_TONE[a.level] || 'info'}">${esc(a.level)}</span>
        <span class="alert-time mono">${clock(a.wall)} · sim ${fmtTime(a.t, true)}</span>
        ${a.read ? '' : '<span class="unread-dot" title="unread"></span>'}
      </div>
      <p class="alert-text">${esc(a.text)}</p>
    </article>`).join('');
    setHtml('alertList', html);
  }

  // Billing
  const plan = billing.plan || {};
  setText('billingCurrent', `${plan.name || '—'} · $${fmtNum(plan.priceMonthly, 0)}/mo · mock`);
  const plans = billing.plans || [];
  const planHtml = plans.map((p) => {
    const current = p.id === billing.planId;
    return `<article class="plan-item${current ? ' current' : ''}">
      <div class="plan-top"><b>${esc(p.name)}</b><span class="plan-price">$${fmtNum(p.priceMonthly, 0)}<small>/mo</small></span></div>
      <p class="plan-desc">${esc(p.description || '')}</p>
      <div class="plan-foot"><span class="muted-tag">min ${esc(p.minMonths)} month${p.minMonths === 1 ? '' : 's'} · simulated</span>
        ${current ? '<span class="mini-badge ok">CURRENT</span>' : `<button type="button" class="btn btn-soft btn-tiny" data-set-plan="${esc(p.id)}">Switch plan</button>`}</div>
    </article>`;
  }).join('');
  setHtml('planList', planHtml);

  const invoices = billing.invoices || [];
  if (invoices.length === 0) {
    setHtml('invoiceList', '<div class="empty-cell">No mock invoices.</div>');
  } else {
    const rows = invoices.map((inv) => `<tr>
      <td class="mono">${esc(inv.id)}</td>
      <td>${esc(inv.planName)}<div class="muted-tag">${esc(inv.period)}</div></td>
      <td>$${fmtNum(inv.amount, 0)} ${esc(inv.currency)}</td>
      <td><span class="mini-badge ${inv.status === 'paid' ? 'ok' : 'warn'}">${esc(String(inv.status).toUpperCase())}</span></td>
      <td class="mono">${inv.paidAt ? clock(inv.paidAt) : '—'}</td>
      <td>${inv.affiliateCode ? `${esc(inv.affiliateCode)} · $${fmtNum(inv.commission)}` : '—'}</td>
      <td>${inv.status === 'paid' ? '<span class="form-hint">settled (mock)</span>' : `<button type="button" class="btn btn-soft btn-tiny" data-pay-invoice="${esc(inv.id)}">Mark paid (mock)</button>`}</td>
    </tr>`).join('');
    setHtml('invoiceList', `<table class="data-table"><thead><tr><th>Invoice</th><th>Plan</th><th>Amount</th><th>Status</th><th>Paid at</th><th>Affiliate</th><th></th></tr></thead><tbody>${rows}</tbody></table>`);
  }

  // Affiliate
  setHtml('affiliateSummary', kvRows([
    ['Commission rate', `${esc(affiliate.ratePct ?? 20)}% recurring on paid invoices (mock)`],
    ['Attribution', affiliate.attributed
      ? `<span class="pos">Attributed to ${esc(affiliate.referredBy)}</span>`
      : '<span class="flat">No referral attributed (organic)</span>'],
    ['Total commission earned', `$${fmtNum(affiliate.totalCommission, 2)} · ${(affiliate.commissions || []).length} payment${(affiliate.commissions || []).length === 1 ? '' : 's'}`],
  ]));
  syncValue('affiliateCode', affiliate.referredBy || '');
  const commissions = affiliate.commissions || [];
  if (commissions.length === 0) {
    setHtml('affiliateCommissions', '<div class="empty-cell">No commissions yet. Attribute a referral code, then mark a mock invoice paid.</div>');
  } else {
    setHtml('affiliateCommissions', commissions.map((c) => `<div class="commission-item">
      <span class="mini-badge ok">$${fmtNum(c.amount)}</span>
      <div><b>${esc(c.code)}</b> · invoice ${esc(c.invoiceId)} ($${fmtNum(c.invoiceAmount)})<div class="muted-tag">${esc(c.ratePct)}% recurring · paid ${clock(c.paidAt)}</div></div>
    </div>`).join(''));
  }

  // Signing info
  const bandAuth = meta?.bandAuth;
  const band = state.risk.band || {};
  setHtml('signingKv', bandAuth ? kvRows([
    ['Algorithm', `${esc(bandAuth.algorithm)} · simulated client-held key`],
    ['Tenant', esc(bandAuth.tenant)],
    ['Guarded keys', esc((bandAuth.guardedKeys || []).join(', '))],
    ['Signing key (lab)', `<code class="mono signing-key">${esc(bandAuth.signingKey)}</code>`],
    ['Nonce', 'unique, single use, expires after 15 min'],
    ['Message', `<code class="mono small">${esc(bandAuth.messageFormat)}</code>`],
    ['Current band', `${fmtPrice(band.floor)} – ${fmtPrice(band.ceiling)} · action ${esc(band.action || state.bot.params.bandAction)}`],
  ]) : kvRows([['Status', 'loading /api/meta…']]));
}

// ------------------------------------------------------------------ Render all

export function renderV1(state) {
  if (!state) return;
  lastState = state;
  renderBots(state);
  renderReports(state);
  renderKeys(state);
  renderSettings(state);
  renderTestnet(state);
}

// ------------------------------------------------------------------ Event bindings

function bindV1Events() {
  const nav = $('mainNav');
  if (nav) {
    nav.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-view]');
      if (!btn) return;
      setView(btn.dataset.view);
    });
  }

  document.addEventListener('click', (e) => {
    const opener = e.target.closest('[data-open-settings]');
    if (opener && api && api.openSettings) {
      api.openSettings();
    }
  });

  // Overlay toggles
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-toggle-config]');
    if (!btn || !lastState) return;
    const key = btn.dataset.toggleConfig;
    if (!['depthShaperEnabled', 'referenceSyncEnabled', 'kpiControllerEnabled'].includes(key)) return;
    const next = !lastState.bot.params[key];
    const res = await control({ action: 'configure', config: { [key]: next } });
    if (res) toast(`${key} ${next ? 'enabled' : 'disabled'}.`, 'ok');
  });

  // Client-signed band action quick change
  const bandApply = $('bandActionApply');
  if (bandApply) {
    bandApply.addEventListener('click', async () => {
      if (!lastState) return;
      const sel = $('bandActionQuick');
      const next = sel ? sel.value : 'halt';
      const current = lastState.bot.params.bandAction || 'halt';
      if (next === current) { toast('Outside-band action is already set to that value.'); return; }
      const patch = { bandAction: next };
      const res = await signedControl({ action: 'configure', config: patch }, patch);
      if (res) toast(res.changed?.length ? `Price band action updated to “${next}” (client-signed).` : 'No change.', 'ok');
    });
  }

  // TWAP ticket
  const sideSel = $('twapSide');
  if (sideSel) {
    sideSel.addEventListener('change', syncTwapSideFields);
    syncTwapSideFields();
  }
  const twapForm = $('twapForm');
  if (twapForm) {
    twapForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const side = $('twapSide')?.value === 'buy' ? 'buy' : 'sell';
      const num = (id) => {
        const raw = $(id)?.value?.trim() ?? '';
        if (raw === '') return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : NaN;
      };
      const durationSec = num('twapDurationSec');
      if (!(durationSec >= 2)) { toast('Duration must be at least 2 seconds.'); return; }
      const payload = {
        action: 'twap-start',
        side,
        durationMs: Math.round(durationSec * 1000),
        maxVolumePct: num('twapMaxVolumePct') ?? 25,
        limitPrice: num('twapLimitPrice'),
        dailyCap: num('twapDailyCap') ?? 0,
        pauseOnDropPct: side === 'sell' ? (num('twapPauseDrop') ?? 0) : 0,
        label: $('twapLabel')?.value?.trim() || '',
      };
      if (side === 'sell') {
        const qty = num('twapQty');
        if (!(qty >= 1)) { toast('TWAP sell quantity must be at least 1 TST.'); return; }
        payload.totalQty = qty;
      } else {
        const quote = num('twapQuote');
        if (!(quote >= 1)) { toast('TWAP buy notional must be at least 1 USDT.'); return; }
        payload.totalQuote = quote;
      }
      const res = await control(payload);
      if (res && res.job) {
        toast(`TWAP #${res.job.id} started · passive ${side} child · max ${res.job.maxVolumePct}% of external volume.`, 'ok');
      }
    });
  }
  const twapJobs = $('twapJobs');
  if (twapJobs) {
    twapJobs.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-twap-cancel]');
      if (!btn) return;
      const res = await control({ action: 'twap-cancel', id: Number(btn.dataset.twapCancel) });
      if (res && res.job) toast(`TWAP #${res.job.id} cancelled.`, 'ok');
    });
  }

  // Kill switch matrix
  const killMatrix = $('killMatrix');
  if (killMatrix) {
    killMatrix.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-kill-scope]');
      if (!btn || !lastState) return;
      const scope = btn.dataset.killScope;
      const scopes = lastState.risk.killSwitch?.scopes || {};
      if (scopes[scope]) {
        const res = await control({ action: 'rearm-switch', scope });
        if (res) toast(`Kill scope “${scope}” rearmed — remaining latches: ${(res.state.risk.killSwitch.active || []).join(', ') || 'none'}.`, 'ok');
      } else {
        const res = await control({ action: 'kill-switch', scope });
        if (res) toast(`KILL SWITCH engaged at ${scope} scope — cancel-all latched.`, 'ok');
      }
    });
  }
  const rearmAll = $('rearmAllBtn');
  if (rearmAll) {
    rearmAll.addEventListener('click', async () => {
      const res = await control({ action: 'rearm-switch', scope: 'all' });
      if (res) toast('All kill-switch scopes rearmed.', 'ok');
    });
  }

  // Data-fault drills
  const faultApply = $('faultApplyBtn');
  if (faultApply) {
    faultApply.addEventListener('click', async () => {
      const fault = {
        wsDown: !!$('faultWsDown')?.checked,
        staleBook: !!$('faultStaleBook')?.checked,
        staleReference: !!$('faultStaleReference')?.checked,
        clockSkewMs: Number($('faultClockSkew')?.value) || 0,
      };
      const res = await control({ action: 'feed-fault', fault });
      if (res) {
        const n = Array.isArray(res.changed) ? res.changed.length : 0;
        toast(n > 0 ? `${n} data-fault field${n === 1 ? '' : 's'} updated — guards re-evaluated.` : 'No fault changes.', 'ok');
      }
    });
  }
  const faultClear = $('faultClearBtn');
  if (faultClear) {
    faultClear.addEventListener('click', async () => {
      const res = await control({ action: 'feed-fault', fault: { wsDown: false, staleBook: false, staleReference: false, clockSkewMs: 0 } });
      if (res) toast('All data faults cleared.', 'ok');
    });
  }
  const drill = $('watchdogDrillBtn');
  if (drill) {
    drill.addEventListener('click', async () => {
      const res = await control({ action: 'watchdog-fault', enabled: true, immediate: true });
      if (res) toast(res.triggered ? 'Heartbeat withheld — watchdog executed cancel-all.' : 'Heartbeat withheld — waiting for the watchdog timeout.', res.triggered ? 'ok' : 'info');
    });
  }
  const restore = $('watchdogRestoreBtn');
  if (restore) {
    restore.addEventListener('click', async () => {
      const res = await control({ action: 'watchdog-fault', enabled: false });
      if (res) toast('Heartbeat restored — watchdog rearmed.', 'ok');
    });
  }

  // Templates
  const tplGrid = $('templateGrid');
  if (tplGrid) {
    tplGrid.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-apply-template]');
      if (!btn) return;
      const id = btn.dataset.applyTemplate;
      let m;
      try { m = await ensureMeta(); } catch (err) { toast('Templates unavailable — could not reach /api/meta.'); return; }
      const tpl = (m.templates || []).find((t) => t.id === id);
      if (!tpl) { toast(`Unknown template: ${id}`); return; }
      const res = await signedControl({ action: 'apply-template', id }, tpl.changes || {});
      if (!res) return;
      const changed = Array.isArray(res.changed) ? res.changed.length : 0;
      toast(`Template “${tpl.name}” applied · ${changed} parameter${changed === 1 ? '' : 's'} changed.`, 'ok');
      if (res.twapTicket) prefillTwap(res.twapTicket);
    });
  }

  // Audit log controls
  const auditFilter = $('auditFilter');
  if (auditFilter) auditFilter.addEventListener('change', () => refreshAudit(true));
  const auditRefresh = $('auditRefreshBtn');
  if (auditRefresh) auditRefresh.addEventListener('click', () => refreshAudit(true));

  // API keys
  const keyForm = $('keyForm');
  if (keyForm) {
    keyForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const perms = [...keyForm.querySelectorAll('input[name="keyPerm"]:checked')].map((el) => el.value);
      const ips = String($('keyIps')?.value || '').split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
      const payload = {
        action: 'key-add',
        key: {
          label: $('keyLabel')?.value?.trim() || '',
          venue: $('keyVenue')?.value?.trim() || 'Simulated venue',
          apiKey: $('keyApiKey')?.value?.trim() || '',
          secret: $('keySecret')?.value || '',
          permissions: perms,
          whitelistedIps: ips,
        },
      };
      if (payload.key.secret.length < 8) { toast('Enter a simulated API secret of at least 8 characters.'); return; }
      const res = await control(payload);
      if (res && res.key) {
        if ($('keySecret')) $('keySecret').value = '';
        toast(`Key sealed · ${res.key.prefix} · ${res.key.statusReason || res.key.status}. Run a signed test to activate.`, 'ok');
      }
    });
  }
  const keyList = $('keyList');
  if (keyList) {
    keyList.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-key-action]');
      if (!btn) return;
      const id = Number(btn.dataset.keyId);
      const action = btn.dataset.keyAction;
      if (action === 'test') {
        const requestIp = $('keyTestIp')?.value || '';
        const res = await control({ action: 'key-test', id, requestIp, signedRequest: true });
        if (res && res.key) toast(`Key ${res.key.prefix} test passed → ACTIVE from ${res.key.lastTestIp}.`, 'ok');
      } else if (action === 'rotate') {
        const res = await control({ action: 'key-rotate', id });
        if (res && res.key) toast(`Key ${res.key.prefix} rotated to v${res.key.version} — new secret sealed, never shown. Signed test required again.`, 'ok');
      } else if (action === 'revoke') {
        const res = await control({ action: 'key-revoke', id });
        if (res && res.key) toast(`Key ${res.key.prefix} revoked — no further use allowed.`, 'ok');
      }
    });
  }

  // Alerts
  const alertForm = $('alertSettingsForm');
  if (alertForm) {
    alertForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const settings = {
        telegramLinked: !!$('alertLinked')?.checked,
        chatId: $('alertChatId')?.value?.trim() || 'sim:ladderlab-ops',
        routing: {
          risk: !!$('routeRisk')?.checked,
          fills: !!$('routeFills')?.checked,
          digest: !!$('routeDigest')?.checked,
          keyEvents: !!$('routeKeyEvents')?.checked,
          reports: !!$('routeReports')?.checked,
        },
      };
      const res = await control({ action: 'alert-settings', settings });
      if (res) toast(res.changed ? 'Alert routing settings saved.' : 'No alert setting changes.', 'ok');
    });
  }
  const cmdForm = $('alertCommandForm');
  if (cmdForm) {
    cmdForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('alertCommandInput');
      const command = input?.value?.trim() || '';
      if (!command) { toast('Type a bot command such as /status.'); return; }
      const res = await control({ action: 'alert-command', command });
      if (res) {
        if (input) input.value = '';
        toast(res.reply || 'Command sent to simulated bot.', 'ok');
      }
    });
  }
  document.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-command]');
    if (!chip) return;
    const command = chip.dataset.command;
    if (!command) return;
    const res = await control({ action: 'alert-command', command });
    if (res) toast(res.reply || 'Command sent to simulated bot.', 'ok');
  });
  const readBtn = $('alertReadBtn');
  if (readBtn) {
    readBtn.addEventListener('click', async () => {
      const res = await control({ action: 'alert-read' });
      if (res) toast(`${res.marked ?? 0} alert${res.marked === 1 ? '' : 's'} marked read.`, 'ok');
    });
  }
  const digestBtn = $('alertDigestBtn');
  if (digestBtn) {
    digestBtn.addEventListener('click', async () => {
      const res = await control({ action: 'alert-digest' });
      if (res) toast('Digest generated and delivered to the simulated outbox.', 'ok');
    });
  }

  // Billing + affiliate
  const planList = $('planList');
  if (planList) {
    planList.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-set-plan]');
      if (!btn) return;
      const res = await control({ action: 'billing-set-plan', planId: btn.dataset.setPlan });
      if (!res) return;
      toast(res.changed && res.invoice
        ? `Switched to ${res.invoice.planName} · mock invoice ${res.invoice.id} issued for $${res.invoice.amount}.`
        : 'Already on this plan.', 'ok');
    });
  }
  const invoiceList = $('invoiceList');
  if (invoiceList) {
    invoiceList.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-pay-invoice]');
      if (!btn) return;
      const res = await control({ action: 'billing-pay', invoiceId: btn.dataset.payInvoice });
      if (res && res.invoice) {
        const inv = res.invoice;
        toast(inv.commission > 0
          ? `Mock invoice ${inv.id} paid · affiliate ${inv.affiliateCode} earned $${inv.commission} (20% recurring).`
          : `Mock invoice ${inv.id} paid (simulated).`, 'ok');
      }
    });
  }
  const affForm = $('affiliateForm');
  if (affForm) {
    affForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = $('affiliateCode')?.value?.trim() || '';
      const res = await control({ action: 'affiliate-set', code });
      if (res && res.affiliate) {
        toast(res.affiliate.attributed
          ? `Referral ${res.affiliate.referredBy} attributed — 20% recurring commission on paid invoices.`
          : 'Affiliate attribution cleared.', 'ok');
      }
    });
  }
  const affClear = $('affiliateClearBtn');
  if (affClear) {
    affClear.addEventListener('click', async () => {
      const res = await control({ action: 'affiliate-set', code: '' });
      if (res) toast('Affiliate attribution cleared.', 'ok');
    });
  }
}

// ------------------------------------------------------------------ Init

export function initV1(apiHandlers) {
  api = apiHandlers || {};
  bindV1Events();
  ensureMeta().catch((err) => console.warn('meta load failed', err));
  setInterval(() => {
    if (currentView === 'reports' && typeof document !== 'undefined' && document.visibilityState !== 'hidden') {
      refreshAudit(false);
    }
  }, 1500);
}
