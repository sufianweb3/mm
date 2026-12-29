const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const round = (v, d = 2) => (Number.isFinite(Number(v)) ? Number(Number(v).toFixed(d)) : null);
const usd = (v, d = 2) => (Number.isFinite(Number(v)) ? `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}` : '—');
const pct = (v, d = 1) => (Number.isFinite(Number(v)) ? `${Number(v).toFixed(d)}%` : '—');
const pad = (n) => String(n).padStart(2, '0');
const simClock = (t) => {
  const s = Math.floor((Number(t) || 0) / 1000);
  const h = Math.floor(s / 3600);
  return `${pad(h)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};

export const REPORT_PERIODS = Object.freeze(['weekly', 'monthly']);

/**
 * Normalize a simulation snapshot into a report model shared by CSV and printable HTML.
 * Reports are generated on demand from the local simulation; nothing is uploaded or emailed.
 */
export function buildReport(snapshot, period = 'weekly', context = {}) {
  const p = String(period).toLowerCase() === 'monthly' ? 'monthly' : 'weekly';
  const s = snapshot || {};
  const m = s.metrics || {};
  const pf = s.portfolio || {};
  const bands = m.depthBands || {};
  const bandRows = ['p1', 'p2', 'p5'].map((key) => {
    const b = bands[key] || {};
    const total = b.total || { total: 0, own: 0, external: 0, ownSharePct: 0 };
    return {
      band: key === 'p1' ? '±1%' : key === 'p2' ? '±2%' : '±5%',
      totalDepth: round(total.total, 2), ownDepth: round(total.own, 2), externalDepth: round(total.external, 2),
      ownSharePct: round(b.total?.ownSharePct ?? 0, 2),
      bidTotal: round(b.bid?.total ?? 0, 2), askTotal: round(b.ask?.total ?? 0, 2),
      bidOwn: round(b.bid?.own ?? 0, 2), askOwn: round(b.ask?.own ?? 0, 2),
    };
  });
  const attribution = pf.pnlAttribution || m.pnlAttribution || { spreadCapture: 0, fees: 0, inventoryMtm: 0, total: 0 };
  const netFlow = m.netFlow || {};
  const volume24 = m.volume24h || {};
  const fills = m.fills || {};
  const kpi = s.kpi || {};
  const risk = s.risk || {};
  const rate = s.reference || {};
  const sla = {
    targetPct: 95,
    quoteUptimePct: round(m.quoteUptimePct, 2),
    spreadUptimePct: round(m.spreadUptimePct, 2),
    spreadSlaBps: m.spreadSlaBps,
    quoteOk: Number(m.quoteUptimePct) >= 95,
    spreadOk: Number(m.spreadUptimePct) >= 95,
  };
  const incidents = (s.events || [])
    .filter((e) => e.level === 'warn' || e.level === 'danger')
    .slice(0, 15)
    .map((e) => ({ t: e.t, level: e.level, type: e.type, text: e.text }));
  const actions = (context.audit || [])
    .filter((e) => /^(config|kill-switch|rearm|feed-fault|twap|billing|affiliate|settings|key\.(add|rotate|revoke|test))/.test(e.action))
    .slice(0, 18)
    .map((e) => ({ wall: e.wall, actor: e.actor, action: e.action, target: e.target, detail: typeof e.detail === 'string' ? e.detail : '' }));
  const twaps = (s.twap?.jobs || []).map((j) => ({
    id: j.id, label: j.label, side: j.side, status: j.status,
    target: j.side === 'sell' ? `${j.totalQty} TST` : `${j.totalQuote} USDT`,
    filledQty: j.filledQty, filledQuote: j.filledQuote, avgFillPrice: j.avgFillPrice,
    arrivalPrice: j.arrivalPrice, arrivalSlipBps: j.slippage?.arrivalBps ?? null, vwapSlipBps: j.slippage?.vwapBps ?? null,
    participationPct: j.participationPct, fillCount: j.fillCount, reason: j.reason,
  }));
  return {
    period: p,
    periodLabel: p === 'monthly' ? 'Monthly review' : 'Weekly report',
    periodDetail: p === 'monthly' ? 'Trailing 30 days (simulated cadence)' : 'Trailing 7 days (simulated cadence)',
    generatedAt: new Date().toISOString(),
    coverageNote: 'Local simulation only. Metrics reflect the current simulated session and the rolling 24h volume window; weekly/monthly cadence is simulated.',
    tenant: context.tenant || 'demo-tenant',
    plan: context.planName || 'Managed Starter',
    pair: s.session?.pair || 'TST/USDT',
    seed: s.session?.seed ?? null,
    simTimeMs: s.session?.t ?? 0,
    simClock: simClock(s.session?.t ?? 0),
    kpi: {
      overall: kpi.overall || 'amber',
      spread: { status: kpi.status?.spread || 'amber', value: kpi.rules?.spread?.value ?? null, limit: kpi.rules?.spread?.limit ?? null, unit: 'bps' },
      depth: { status: kpi.status?.depth || 'amber', value: kpi.rules?.depth?.value ?? null, limit: kpi.rules?.depth?.limit ?? null, unit: 'USDT' },
      volume: { status: kpi.status?.volume || 'amber', value: kpi.rules?.volume?.value ?? null, limit: kpi.rules?.volume?.limit ?? null, unit: 'USDT' },
      controller: kpi.controller?.enabled ? (kpi.controller?.active ? 'active (tightening within guardrails)' : 'enabled, no tightening needed') : 'off',
      compliance: 'Path A compliant only: no volume/wash module. Volume can only come from external taker flow.',
    },
    sla,
    depth: bandRows,
    volume: {
      rolling24hTotalQuote: round(volume24.totalQuote, 2),
      rolling24hOwnQuote: round(volume24.ownQuote, 2),
      rolling24hOwnSharePct: round(volume24.ownSharePct, 2),
      rolling24hTrades: volume24.trades ?? 0,
      sessionTotalQuote: round(m.totalVolumeQuote, 2),
      sessionTrades: m.totalTrades ?? 0,
      ownFills: { total: fills.total ?? 0, base: fills.base ?? 0, cleanup: fills.cleanup ?? 0, twap: fills.twap ?? 0 },
      ownFillVolumeQuote: round(pf.volumeQuote, 2),
    },
    inventory: {
      base: round(pf.base, 4), quote: round(pf.quote, 2), baseValue: round(pf.baseValue, 2),
      equity: round(pf.equity, 2), initialEquity: round(pf.initialEquity, 2),
      ratioPct: round(pf.inventoryRatioPct, 3), targetPct: risk.inventory?.targetPct ?? null,
      deviationPp: round(risk.inventory?.deviationPp ?? 0, 3), maxDeviationPp: risk.inventory?.maxDeviationPp ?? null,
      avgCost: round(pf.avgCost, 6), botState: s.bot?.state || 'ACTIVE', botReason: s.bot?.reason || '',
    },
    netFlow: {
      boughtQty: round(netFlow.boughtQty ?? pf.buyQty, 4), soldQty: round(netFlow.soldQty ?? pf.sellQty, 4),
      netTokensBought: round(netFlow.netTokensBought ?? pf.netTokensBought, 4),
      twapBuyQty: round(netFlow.twapBuyQty ?? pf.twapBuyQty, 4), twapSellQty: round(netFlow.twapSellQty ?? pf.twapSellQty, 4),
      twapBuyQuote: round(netFlow.twapBuyQuote ?? pf.twapBuyQuote, 2), twapSellQuote: round(netFlow.twapSellQuote ?? pf.twapSellQuote, 2),
    },
    pnl: {
      spreadCapture: round(attribution.spreadCapture, 2), fees: round(attribution.fees, 2),
      inventoryMtm: round(attribution.inventoryMtm, 2), total: round(attribution.total ?? pf.totalPnl, 2),
      totalPct: round(pf.totalPnlPct, 3), realized: round(pf.realizedPnl, 2), unrealized: round(pf.unrealizedPnl, 2),
      feesPaid: round(pf.feesPaid, 2),
      reconciliation: 'spread capture + fees + inventory MTM = total PnL',
    },
    reference: {
      price: round(rate.price, 6), deviationBps: round(rate.deviationBps, 2), stale: !!rate.stale,
      syncEnabled: !!rate.syncEnabled, followSpeedPct: rate.followSpeedPct, maxDeviationBps: rate.maxDeviationBps,
      parityNote: m.crossVenueParity?.note || '',
    },
    risk: {
      state: risk.state || 'ACTIVE', killScopes: risk.killSwitch?.active || [],
      breakerTrips: risk.breaker?.trips ?? 0, bandOutside: !!risk.band?.outside,
      drawdownPct: round(risk.drawdown?.drawdownPct ?? 0, 3), drawdownLimitPct: risk.drawdown?.limitPct ?? null,
      dataGuardActive: !!risk.dataGuard?.active, referenceGuardActive: !!risk.reference?.guardActive,
    },
    twaps,
    incidents,
    actions,
  };
}

/** Flat, spreadsheet-friendly CSV with a stable section/metric/value/note schema. */
export function reportToCsv(report) {
  const rows = [
    ['section', 'metric', 'value', 'unit_or_note'],
    ['report', 'type', report.periodLabel, report.periodDetail],
    ['report', 'generated_at', report.generatedAt, 'UTC wall clock'],
    ['report', 'tenant', report.tenant, `plan: ${report.plan}`],
    ['report', 'pair', report.pair, `seed ${report.seed} · sim clock ${report.simClock}`],
    ['report', 'coverage', 'local simulation', report.coverageNote],
    ['kpi', 'overall', report.kpi.overall, 'green/amber/red'],
    ['kpi', 'spread_rule', report.kpi.spread.value ?? '', `status ${report.kpi.spread.status}; limit ${report.kpi.spread.limit} bps`],
    ['kpi', 'depth_rule', report.kpi.depth.value ?? '', `status ${report.kpi.depth.status}; limit ${report.kpi.depth.limit} USDT; own depth ±2%`],
    ['kpi', 'volume_rule', report.kpi.volume.value ?? '', `status ${report.kpi.volume.status}; limit ${report.kpi.volume.limit} USDT rolling 24h`],
    ['kpi', 'controller', report.kpi.controller, report.kpi.compliance],
    ['sla', 'quote_uptime_pct', report.sla.quoteUptimePct ?? '', `target >= ${report.sla.targetPct}%`],
    ['sla', 'spread_uptime_pct', report.sla.spreadUptimePct ?? '', `spread <= ${report.sla.spreadSlaBps} bps; target >= ${report.sla.targetPct}%`],
  ];
  for (const d of report.depth) {
    rows.push(['depth', `${d.band}_total_usdt`, d.totalDepth ?? '', `bid ${d.bidTotal ?? ''} / ask ${d.askTotal ?? ''}`]);
    rows.push(['depth', `${d.band}_own_usdt`, d.ownDepth ?? '', `own share ${d.ownSharePct ?? ''}%`]);
    rows.push(['depth', `${d.band}_external_usdt`, d.externalDepth ?? '', '']);
    rows.push(['depth', `${d.band}_own_share_pct`, d.ownSharePct ?? '', '']);
  }
  rows.push(['volume', 'rolling_24h_total_usdt', report.volume.rolling24hTotalQuote ?? '', `${report.volume.rolling24hTrades} trades`]);
  rows.push(['volume', 'rolling_24h_own_usdt', report.volume.rolling24hOwnQuote ?? '', `${report.volume.rolling24hOwnSharePct ?? ''}% own share`]);
  rows.push(['volume', 'rolling_24h_own_share_pct', report.volume.rolling24hOwnSharePct ?? '', '']);
  rows.push(['volume', 'session_total_usdt', report.volume.sessionTotalQuote ?? '', `${report.volume.sessionTrades} trade prints`]);
  rows.push(['volume', 'own_fills', report.volume.ownFills.total, `base ${report.volume.ownFills.base}; cleanup ${report.volume.ownFills.cleanup}; twap ${report.volume.ownFills.twap}`]);
  rows.push(['inventory', 'base_tst', report.inventory.base ?? '', '']);
  rows.push(['inventory', 'quote_usdt', report.inventory.quote ?? '', '']);
  rows.push(['inventory', 'base_value_usdt', report.inventory.baseValue ?? '', '']);
  rows.push(['inventory', 'equity_usdt', report.inventory.equity ?? '', `initial ${report.inventory.initialEquity ?? ''}`]);
  rows.push(['inventory', 'token_weight_pct', report.inventory.ratioPct ?? '', `target ${report.inventory.targetPct ?? ''}%`]);
  rows.push(['inventory', 'drift_pp', report.inventory.deviationPp ?? '', `max ±${report.inventory.maxDeviationPp ?? ''}pp`]);
  rows.push(['inventory', 'bot_state', report.inventory.botState, report.inventory.botReason]);
  rows.push(['net_flow', 'bought_qty_tst', report.netFlow.boughtQty ?? '', '']);
  rows.push(['net_flow', 'sold_qty_tst', report.netFlow.soldQty ?? '', '']);
  rows.push(['net_flow', 'net_tokens_bought_tst', report.netFlow.netTokensBought ?? '', 'positive = net bought']);
  rows.push(['net_flow', 'twap_buy_qty_tst', report.netFlow.twapBuyQty ?? '', `$${report.netFlow.twapBuyQuote ?? ''}`]);
  rows.push(['net_flow', 'twap_sell_qty_tst', report.netFlow.twapSellQty ?? '', `$${report.netFlow.twapSellQuote ?? ''}`]);
  rows.push(['pnl', 'spread_capture_usdt', report.pnl.spreadCapture ?? '', 'edge vs fair at fill']);
  rows.push(['pnl', 'fees_usdt', report.pnl.fees ?? '', 'negative = cost']);
  rows.push(['pnl', 'inventory_mtm_usdt', report.pnl.inventoryMtm ?? '', 'residual mark-to-market']);
  rows.push(['pnl', 'total_pnl_usdt', report.pnl.total ?? '', report.pnl.reconciliation]);
  rows.push(['pnl', 'total_pnl_pct', report.pnl.totalPct ?? '', '']);
  rows.push(['reference', 'price', report.reference.price ?? '', `deviation ${report.reference.deviationBps ?? ''} bps; stale ${report.reference.stale}`]);
  rows.push(['reference', 'max_deviation_bps', report.reference.maxDeviationBps ?? '', `follow speed ${report.reference.followSpeedPct ?? ''}%/tick`]);
  rows.push(['risk', 'state', report.risk.state, `kill scopes: ${report.risk.killScopes.join('+') || 'none'}`]);
  rows.push(['risk', 'breaker_trips', report.risk.breakerTrips ?? '', `drawdown ${report.risk.drawdownPct ?? ''}% / limit ${report.risk.drawdownLimitPct ?? ''}%`]);
  for (const t of report.twaps) {
    rows.push(['twap', `job_${t.id}_${t.side}`, t.status, `${t.target}; filled ${t.filledQty} TST / $${t.filledQuote}; avg ${t.avgFillPrice ?? ''}; arrival ${t.arrivalPrice ?? ''}; arrival slippage ${t.arrivalSlipBps ?? ''} bps; vwap slippage ${t.vwapSlipBps ?? ''} bps; participation ${t.participationPct ?? ''}%`]);
  }
  report.incidents.forEach((e, i) => rows.push(['incident', `incident_${i + 1}`, `${simClock(e.t)} ${e.level}`, e.text]));
  report.actions.forEach((a, i) => rows.push(['action', `action_${i + 1}`, `${a.wall} ${a.actor} ${a.action}`, `${a.target}${a.detail ? ` — ${a.detail}` : ''}`]));
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

function statusChip(status) {
  const s = ['green', 'amber', 'red'].includes(status) ? status : 'amber';
  const label = s === 'green' ? 'GREEN' : s === 'amber' ? 'AMBER' : 'RED';
  return `<span class="chip ${s}">${label}</span>`;
}

/** Printable standalone HTML report (use browser Print → Save as PDF; no external assets). */
export function reportToHtml(report) {
  const k = report.kpi;
  const depthRows = report.depth.map((d) => `<tr><td>${esc(d.band)}</td><td>${usd(d.bidTotal)} / ${usd(d.askTotal)}</td><td><b>${usd(d.totalDepth)}</b></td><td>${usd(d.ownDepth)}</td><td>${usd(d.externalDepth)}</td><td>${pct(d.ownSharePct)}</td></tr>`).join('');
  const twapRows = report.twaps.length
    ? report.twaps.map((t) => `<tr><td>#${t.id} ${esc(t.label)}</td><td>${esc(t.side.toUpperCase())}</td><td>${esc(t.status)}</td><td>${esc(t.target)}</td><td>${t.filledQty} TST / ${usd(t.filledQuote)}</td><td>${t.avgFillPrice ?? '—'}</td><td>${t.arrivalPrice ?? '—'}</td><td>${t.arrivalSlipBps === null ? '—' : `${t.arrivalSlipBps >= 0 ? '+' : ''}${t.arrivalSlipBps.toFixed(2)} bps`}</td><td>${t.vwapSlipBps === null ? '—' : `${t.vwapSlipBps >= 0 ? '+' : ''}${t.vwapSlipBps.toFixed(2)} bps`}</td><td>${pct(t.participationPct)}</td></tr>`).join('')
    : '<tr><td colspan="10" class="muted">No TWAP jobs in this session.</td></tr>';
  const incidentRows = report.incidents.length
    ? report.incidents.map((e) => `<tr><td>${simClock(e.t)}</td><td>${esc(e.level.toUpperCase())}</td><td>${esc(e.text)}</td></tr>`).join('')
    : '<tr><td colspan="3" class="muted">No warn/danger incidents recorded in the retained event window.</td></tr>';
  const actionRows = report.actions.length
    ? report.actions.map((a) => `<tr><td>${esc(a.wall.replace('T', ' ').slice(0, 19))}Z</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.target)}</td><td>${esc(a.detail)}</td></tr>`).join('')
    : '<tr><td colspan="5" class="muted">No config, risk or key actions in the retained audit window.</td></tr>';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>LadderLab · ${esc(report.periodLabel)} · ${esc(report.pair)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 34px 40px 48px; font: 13px/1.5 "Segoe UI", system-ui, sans-serif; color: #16202e; background: #f3f6fa; }
  .sheet { max-width: 1080px; margin: 0 auto; background: #fff; border: 1px solid #d9e2ee; border-radius: 12px; padding: 34px 38px; box-shadow: 0 12px 30px rgba(20, 40, 70, 0.08); }
  header { display: flex; justify-content: space-between; gap: 20px; align-items: flex-start; border-bottom: 2px solid #16202e; padding-bottom: 16px; }
  header h1 { margin: 0; font-size: 24px; letter-spacing: -0.01em; }
  header .brand { font-size: 11px; font-weight: 800; letter-spacing: 0.16em; color: #2563d9; text-transform: uppercase; }
  header .meta { text-align: right; font-size: 12px; color: #53627a; line-height: 1.55; }
  h2 { margin: 26px 0 8px; font-size: 15px; border-bottom: 1px solid #d9e2ee; padding-bottom: 5px; }
  h3 { margin: 16px 0 6px; font-size: 13px; color: #35445c; }
  p { margin: 6px 0; }
  .muted { color: #6b7a92; }
  .note { background: #f5f8fd; border: 1px solid #d9e2ee; border-radius: 8px; padding: 9px 12px; color: #34445c; font-size: 12px; }
  .cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-top: 18px; }
  .card { border: 1px solid #d9e2ee; border-radius: 9px; padding: 12px 14px; }
  .card .label { font-size: 10px; font-weight: 700; letter-spacing: 0.09em; text-transform: uppercase; color: #6b7a92; }
  .card .value { font-size: 21px; font-weight: 700; margin-top: 3px; font-variant-numeric: tabular-nums; }
  .card .sub { font-size: 11px; color: #6b7a92; margin-top: 2px; }
  .chip { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 10px; font-weight: 800; letter-spacing: 0.06em; }
  .chip.green { background: #dcf7ec; color: #0a6a4c; }
  .chip.amber { background: #fdf0d5; color: #8a5a08; }
  .chip.red { background: #ffe1e6; color: #a11631; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0 4px; font-size: 12px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #e6edf6; vertical-align: top; }
  th { font-size: 10px; text-transform: uppercase; letter-spacing: 0.07em; color: #53627a; background: #f7f9fc; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .split { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; }
  .bar { height: 9px; border-radius: 99px; background: #e8eef6; overflow: hidden; margin-top: 6px; }
  .bar > i { display: block; height: 100%; background: #2563d9; }
  footer { margin-top: 28px; border-top: 1px solid #d9e2ee; padding-top: 12px; font-size: 11px; color: #6b7a92; }
  .print-hint { text-align: center; margin: 14px auto 0; color: #6b7a92; font-size: 12px; }
  @media print { body { background: #fff; padding: 0; } .sheet { border: 0; box-shadow: none; padding: 8mm; max-width: none; } .print-hint { display: none; } h2 { break-after: avoid; } table, .cards { break-inside: avoid; } }
  @media (max-width: 760px) { .cards { grid-template-columns: repeat(2, 1fr); } .split { grid-template-columns: 1fr; } body { padding: 14px; } .sheet { padding: 20px; } }
</style></head>
<body><div class="sheet">
  <header>
    <div><div class="brand">LadderLab · Local MM testnet</div><h1>${esc(report.periodLabel)} — ${esc(report.pair)}</h1><p class="muted">${esc(report.periodDetail)} · tenant <b>${esc(report.tenant)}</b> · plan <b>${esc(report.plan)}</b></p></div>
    <div class="meta">Generated ${esc(report.generatedAt.replace('T', ' ').slice(0, 19))}Z<br>Seed ${esc(report.seed)} · sim clock ${esc(report.simClock)}<br>Simulation only — no live venue</div>
  </header>
  <p class="note">${esc(report.coverageNote)} ${esc(k.compliance)}</p>

  <div class="cards">
    <div class="card"><div class="label">Exchange KPI</div><div class="value">${statusChip(k.overall)}</div><div class="sub">spread ${esc(k.spread.status)} · depth ${esc(k.depth.status)} · volume ${esc(k.volume.status)}</div></div>
    <div class="card"><div class="label">Quote uptime</div><div class="value">${pct(report.sla.quoteUptimePct)}</div><div class="sub">SLA target ≥ ${report.sla.targetPct}% · ${report.sla.quoteOk ? 'met' : 'below target'}</div></div>
    <div class="card"><div class="label">Spread SLA uptime</div><div class="value">${pct(report.sla.spreadUptimePct)}</div><div class="sub">quoted spread ≤ ${report.sla.spreadSlaBps} bps · ${report.sla.spreadOk ? 'met' : 'below target'}</div></div>
    <div class="card"><div class="label">Total PnL (MTM)</div><div class="value">${usd(report.pnl.total)}</div><div class="sub">${report.pnl.totalPct >= 0 ? '+' : ''}${report.pnl.totalPct}% on ${usd(report.inventory.initialEquity)} initial equity</div></div>
  </div>

  <h2>KPIs vs SLA</h2>
  <table><thead><tr><th>KPI rule</th><th>Measured</th><th>Limit</th><th>Status</th></tr></thead><tbody>
    <tr><td>Quoted spread</td><td>${k.spread.value === null ? '—' : `${Number(k.spread.value).toFixed(2)} bps`}</td><td>≤ ${k.spread.limit} bps</td><td>${statusChip(k.spread.status)}</td></tr>
    <tr><td>Own depth ±2%</td><td>${usd(k.depth.value)}</td><td>≥ ${usd(k.depth.limit)}</td><td>${statusChip(k.depth.status)}</td></tr>
    <tr><td>Rolling 24h volume (venue)</td><td>${usd(k.volume.value)}</td><td>≥ ${usd(k.volume.limit)}</td><td>${statusChip(k.volume.status)}</td></tr>
    <tr><td>Exchange-KPI controller</td><td colspan="2">${esc(k.controller)}</td><td>guardrailed</td></tr>
  </tbody></table>

  <h2>Depth ±1% / ±2% / ±5% of mid</h2>
  <table><thead><tr><th>Band</th><th>Bid total / Ask total</th><th>Total depth</th><th>Own depth</th><th>External depth</th><th>Own share</th></tr></thead><tbody>${depthRows}</tbody></table>

  <div class="split">
    <div>
      <h2>Volume &amp; own share</h2>
      <table><tbody>
        <tr><td>Rolling 24h venue volume</td><td class="num">${usd(report.volume.rolling24hTotalQuote)}</td></tr>
        <tr><td>Rolling 24h own fill volume</td><td class="num">${usd(report.volume.rolling24hOwnQuote)} (${pct(report.volume.rolling24hOwnSharePct)})</td></tr>
        <tr><td>24h trade prints</td><td class="num">${report.volume.rolling24hTrades}</td></tr>
        <tr><td>Session total venue volume</td><td class="num">${usd(report.volume.sessionTotalQuote)}</td></tr>
        <tr><td>Own fills (total / base / cleanup / TWAP)</td><td class="num">${report.volume.ownFills.total} / ${report.volume.ownFills.base} / ${report.volume.ownFills.cleanup} / ${report.volume.ownFills.twap}</td></tr>
      </tbody></table>
    </div>
    <div>
      <h2>Net tokens bought / sold</h2>
      <table><tbody>
        <tr><td>Bought (all strategies)</td><td class="num">${report.netFlow.boughtQty} TST</td></tr>
        <tr><td>Sold (all strategies)</td><td class="num">${report.netFlow.soldQty} TST</td></tr>
        <tr><td><b>Net tokens bought</b></td><td class="num"><b>${report.netFlow.netTokensBought >= 0 ? '+' : ''}${report.netFlow.netTokensBought} TST</b></td></tr>
        <tr><td>TWAP buy / sell</td><td class="num">${report.netFlow.twapBuyQty} TST (${usd(report.netFlow.twapBuyQuote)}) / ${report.netFlow.twapSellQty} TST (${usd(report.netFlow.twapSellQuote)})</td></tr>
      </tbody></table>
    </div>
  </div>

  <div class="split">
    <div>
      <h2>PnL attribution</h2>
      <table><thead><tr><th>Component</th><th class="num">USDT</th></tr></thead><tbody>
        <tr><td>Spread capture (edge vs fair at fill)</td><td class="num">${usd(report.pnl.spreadCapture)}</td></tr>
        <tr><td>Fees / rebates</td><td class="num">${usd(report.pnl.fees)}</td></tr>
        <tr><td>Inventory mark-to-market</td><td class="num">${usd(report.pnl.inventoryMtm)}</td></tr>
        <tr><td><b>Total PnL</b></td><td class="num"><b>${usd(report.pnl.total)}</b></td></tr>
      </tbody></table>
      <p class="muted">${esc(report.pnl.reconciliation)}. Realized ${usd(report.pnl.realized)} · unrealized ${usd(report.pnl.unrealized)} · fees paid ${usd(report.pnl.feesPaid)}.</p>
    </div>
    <div>
      <h2>Inventory balance</h2>
      <table><tbody>
        <tr><td>TST / USDT</td><td class="num">${report.inventory.base} TST / ${usd(report.inventory.quote)}</td></tr>
        <tr><td>Token value at fair</td><td class="num">${usd(report.inventory.baseValue)}</td></tr>
        <tr><td>Equity</td><td class="num">${usd(report.inventory.equity)}</td></tr>
        <tr><td>Token weight (drift)</td><td class="num">${pct(report.inventory.ratioPct)} (${report.inventory.deviationPp >= 0 ? '+' : ''}${report.inventory.deviationPp}pp)</td></tr>
        <tr><td>Target / guard</td><td class="num">${report.inventory.targetPct ?? '—'}% / ±${report.inventory.maxDeviationPp ?? '—'}pp</td></tr>
        <tr><td>Bot state</td><td class="num">${esc(report.inventory.botState)}</td></tr>
      </tbody></table>
    </div>
  </div>

  <h2>Reference price &amp; risk state</h2>
  <table><tbody>
    <tr><td>Reference (simulated 3-venue index) vs venue fair</td><td>${report.reference.price ?? '—'} · deviation ${report.reference.deviationBps ?? '—'} bps ${report.reference.stale ? '(STALE)' : `(max ±${report.reference.maxDeviationBps} bps)`}</td><td>sync ${report.reference.syncEnabled ? 'on' : 'off'} · follow ${report.reference.followSpeedPct}%/tick</td></tr>
    <tr><td>Risk state</td><td>${esc(report.risk.state)}${report.risk.killScopes.length ? ` · kill latches: ${esc(report.risk.killScopes.join(', '))}` : ''}</td><td>breaker trips ${report.risk.breakerTrips} · drawdown ${report.risk.drawdownPct}% / ${report.risk.drawdownLimitPct}%</td></tr>
    <tr><td>Cross-venue parity</td><td colspan="2">${esc(report.reference.parityNote)}</td></tr>
  </tbody></table>

  <h2>TWAP executions &amp; slippage</h2>
  <table><thead><tr><th>Job</th><th>Side</th><th>Status</th><th>Target</th><th>Filled</th><th>Avg fill</th><th>Arrival</th><th>vs arrival</th><th>vs market VWAP</th><th>Participation</th></tr></thead><tbody>${twapRows}</tbody></table>
  <p class="muted">Slippage is signed so positive = favourable for the client. Participation = own TWAP fills ÷ total market volume printed while the job was active (capped by max % of volume).</p>

  <h2>Incidents &amp; actions taken</h2>
  <h3>Warn / danger timeline (retained window)</h3>
  <table><thead><tr><th>Sim time</th><th>Level</th><th>Event</th></tr></thead><tbody>${incidentRows}</tbody></table>
  <h3>Change history (audit excerpt)</h3>
  <table><thead><tr><th>Wall time (UTC)</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead><tbody>${actionRows}</tbody></table>

  <footer>Generated locally by LadderLab — zero third-party connections. Path A compliant: no self-trade / wash-volume module; every own fill comes from simulated external taker flow. Weekly/monthly delivery and PDF export are simulated via this printable page and CSV download.</footer>
</div><p class="print-hint">Use your browser’s Print dialog (Ctrl+P) to save this page as a PDF.</p></body></html>`;
}
