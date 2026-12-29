const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function lowerIsBetter(value, limit, warnPct) {
  if (!(limit > 0)) return 'green';
  if (value === null || value === undefined || !Number.isFinite(value)) return 'red';
  if (value <= (limit * warnPct) / 100 + 1e-9) return 'green';
  if (value <= limit + 1e-9) return 'amber';
  return 'red';
}

function higherIsBetter(value, limit, warnPct) {
  if (!(limit > 0)) return 'green';
  if (!Number.isFinite(value)) return 'red';
  if (value >= limit - 1e-9) return 'green';
  if (value >= (limit * warnPct) / 100 - 1e-9) return 'amber';
  return 'red';
}

/**
 * Exchange-KPI status + controller (Biconomy-style simulated venue rules).
 * Pure function of the latest quoted metrics and rule thresholds.
 *
 * Compliance: the controller may only TIGHTEN quoting (tighter spread target, larger depth)
 * and only within the normal guardrails (breaker, inventory, balances, max order/total notional).
 * It never generates volume. The volume floor is measured from real simulated external flow.
 */
export function evaluateExchangeKpi(inputs, cfg) {
  const warnPct = cfg.kpiRuleWarnPct;
  const spreadLimit = cfg.kpiRuleMaxSpreadBps;
  const depthLimit = cfg.kpiRuleMinDepth2Pct;
  const volumeLimit = cfg.kpiRuleMinVolume24h;
  const quoteSpreadBps = inputs.quoteSpreadBps ?? null;
  const depth = inputs.ownDepth2Pct ?? 0;
  const volume = inputs.volume24hQuote ?? 0;
  const elapsedMs = inputs.elapsedMs ?? 0;

  const spreadStatus = lowerIsBetter(quoteSpreadBps, spreadLimit, warnPct);
  const depthStatus = higherIsBetter(depth, depthLimit, warnPct);
  const volumeStatus = elapsedMs < 5000 && volume <= 0
    ? 'amber' // warming up: not enough session history for a run-rate yet
    : higherIsBetter(volume, volumeLimit, warnPct);

  const statuses = [spreadStatus, depthStatus, volumeStatus];
  const overall = statuses.includes('red') ? 'red' : statuses.includes('amber') ? 'amber' : 'green';
  const enabled = !!cfg.kpiControllerEnabled;

  let spreadTightenMult = 1;
  let sizeBoostMult = 1;
  const notes = [];
  if (enabled) {
    if (quoteSpreadBps !== null && spreadLimit > 0 && quoteSpreadBps > spreadLimit + 1e-9) {
      const floor = 1 - cfg.kpiTightenMaxPct / 100;
      spreadTightenMult = clamp(spreadLimit / quoteSpreadBps, floor, 1);
      notes.push(`Spread ${quoteSpreadBps.toFixed(1)} bps above ${spreadLimit} bps rule → target tightened ×${spreadTightenMult.toFixed(2)}`);
    }
    if (depthLimit > 0 && depth < depthLimit - 1e-9) {
      const cap = 1 + cfg.kpiDepthBoostMaxPct / 100;
      sizeBoostMult = depth > 0 ? clamp(depthLimit / depth, 1, cap) : cap;
      notes.push(`Own depth ±2% $${Math.round(depth)} below $${depthLimit} rule → order size ×${sizeBoostMult.toFixed(2)}`);
    }
    if (volumeStatus !== 'green') {
      notes.push('Volume floor is met only by real external flow — no volume module (Path A).');
    }
  }

  const action = spreadTightenMult < 1 || sizeBoostMult > 1;
  return {
    overall,
    status: { spread: spreadStatus, depth: depthStatus, volume: volumeStatus },
    rules: {
      spread: { value: quoteSpreadBps, limit: spreadLimit, unit: 'bps', status: spreadStatus, higherIsBetter: false },
      depth: { value: depth, limit: depthLimit, unit: 'USDT', status: depthStatus, higherIsBetter: true },
      volume: { value: volume, limit: volumeLimit, unit: 'USDT', status: volumeStatus, higherIsBetter: true },
    },
    controller: {
      enabled,
      active: enabled && action,
      spreadTightenMult,
      sizeBoostMult,
      notes,
    },
    compliance: 'Volume module not built (Path A). KPI controller only tightens spread/depth; own fills only come from external takers.',
  };
}
