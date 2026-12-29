import crypto from 'node:crypto';
import { AuditLog } from '../engine/audit.js';
import { SecretVault, EGRESS_IPS } from './vault.js';

/** Config keys that can only change with a simulated client signature. */
export const BAND_GUARDED_KEYS = Object.freeze(['priceBandPct', 'bandAction']);

const nowIso = () => new Date().toISOString();
const bad = (message) => {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
};
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export const PLANS = Object.freeze([
  { id: 'self-serve', name: 'Self-serve', priceMonthly: 299, minMonths: 1, description: 'Per exchange-pair. Liquidity, depth, TWAP, price band; dashboard, alerts, 3-day trial.' },
  { id: 'managed-starter', name: 'Managed Starter', priceMonthly: 2500, minMonths: 3, description: '1 token, up to 3 exchanges, weekly report, KPI SLA.' },
  { id: 'managed-growth', name: 'Managed Growth', priceMonthly: 5000, minMonths: 3, description: '1 token, up to 6 exchanges, cross-venue sync, TWAP distribution, daily call-outs.' },
]);

const DEFAULT_SETTINGS = Object.freeze({
  telegramLinked: true,
  chatId: 'sim:ladderlab-ops',
  routing: { risk: true, fills: false, digest: true, keyEvents: true, reports: true },
});

const MAX_ALERTS = 200;

/**
 * Local platform services: alert outbox (simulated Telegram), API-key lifecycle events,
 * mock billing + affiliate attribution and report/audit wiring. No external calls.
 */
export class Platform {
  constructor({ audit = new AuditLog() } = {}) {
    this.audit = audit;
    this.vault = new SecretVault();
    this.alertSeq = 0;
    this.alerts = [];
    this.settings = { ...DEFAULT_SETTINGS, routing: { ...DEFAULT_SETTINGS.routing } };

    // Simulated client-held signing key for price-band changes (HMAC-SHA256; lab only).
    this.bandSigningKey = crypto.randomBytes(24).toString('hex');
    this.bandNonces = new Map(); // nonce -> wall ms first seen (replay protection)

    const plan = PLANS.find((p) => p.id === 'managed-starter');
    this.invoiceSeq = 1001;
    this.billing = {
      tenant: 'demo-tenant',
      planId: plan.id,
      invoices: [{
        id: 'INV-1001', planId: plan.id, planName: plan.name, amount: plan.priceMonthly, currency: 'USDT',
        status: 'unpaid', period: 'Month 1 (simulated)', issuedAt: nowIso(), paidAt: null,
        affiliateCode: null, commission: 0,
      }],
    };
    this.affiliate = {
      code: 'MM-PARTNER20', ratePct: 20, attributed: false, referredBy: null,
      commissions: [], totalCommission: 0,
    };
  }

  _audit({ actor = 'operator', simTime = 0, action, target = '', before = null, after = null, detail = '' }) {
    return this.audit.add({
      t: simTime, simTime, actor, action, target, before, after, detail,
    });
  }

  _pushAlert(kind, level, text, simTime = 0, extra = {}) {
    const alert = {
      id: ++this.alertSeq,
      wall: nowIso(),
      t: Number.isFinite(Number(simTime)) ? Number(simTime) : 0,
      kind,
      level,
      text: String(text).slice(0, 800),
      delivered: !!this.settings.telegramLinked,
      read: false,
      ...extra,
    };
    this.alerts.push(alert);
    if (this.alerts.length > MAX_ALERTS) this.alerts.splice(0, this.alerts.length - MAX_ALERTS);
    return alert;
  }

  /** Wiring for engine events: warn/danger events and optional fill alerts go to the outbox. */
  handleEngineEvent(evt) {
    if (!evt || evt.kind !== 'event' || !evt.event) return null;
    const e = evt.event;
    if ((e.level === 'warn' || e.level === 'danger') && this.settings.routing.risk) {
      return this._pushAlert('risk', e.level, e.text, e.t);
    }
    if (e.type === 'fill' && this.settings.routing.fills) {
      return this._pushAlert('fill', 'info', e.text, e.t);
    }
    return null;
  }

  unreadCount() {
    return this.alerts.reduce((n, a) => n + (a.read ? 0 : 1), 0);
  }

  markAlertsRead({ simTime = 0, actor = 'operator' } = {}) {
    let n = 0;
    for (const alert of this.alerts) {
      if (!alert.read) {
        alert.read = true;
        n++;
      }
    }
    if (n > 0) this._audit({ actor, simTime, action: 'alerts.read', target: 'outbox', detail: { marked: n } });
    return n;
  }

  updateSettings(patch = {}, { simTime = 0, actor = 'operator' } = {}) {
    const before = { ...this.settings, routing: { ...this.settings.routing } };
    if (typeof patch.telegramLinked === 'boolean') this.settings.telegramLinked = patch.telegramLinked;
    if (typeof patch.chatId === 'string' && patch.chatId.trim()) this.settings.chatId = patch.chatId.trim().slice(0, 48);
    if (patch.routing && typeof patch.routing === 'object' && !Array.isArray(patch.routing)) {
      for (const key of Object.keys(DEFAULT_SETTINGS.routing)) {
        if (typeof patch.routing[key] === 'boolean') this.settings.routing[key] = patch.routing[key];
      }
    }
    const after = { ...this.settings, routing: { ...this.settings.routing } };
    const changed = JSON.stringify(before) !== JSON.stringify(after);
    if (changed) {
      this._audit({ actor, simTime, action: 'settings.alerts', target: 'alert-routing', before, after });
    }
    return { changed, settings: after };
  }

  /** Simulated Telegram bot commands. Returns { reply, alert }. */
  command(sim, rawText, { actor = 'telegram-sim', simTime = null } = {}) {
    const text = String(rawText ?? '').trim().slice(0, 200);
    const t = simTime === null ? sim.t : simTime;
    const before = { commands: true };
    if (!text.startsWith('/')) throw bad('Bot commands start with "/" — try /help');
    const parts = text.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const arg = (parts[1] || '').toLowerCase();
    let reply;
    try {
      if (!this.settings.telegramLinked) {
        reply = 'Telegram is not linked in Settings — command ignored.';
      } else if (cmd === '/help') {
        reply = 'Commands: /status · /pause · /resume · /kill <bot|token|tenant|global> · /rearm [scope|all] · /twap cancel <id>';
      } else if (cmd === '/status') {
        const s = sim.getSnapshot();
        reply = `State ${s.bot.state} · equity $${s.portfolio.equity} · PnL ${s.portfolio.totalPnl >= 0 ? '+' : ''}$${s.portfolio.totalPnl} · spread ${s.metrics.quoteSpreadBps ?? '—'} bps · depth ±2% $${s.metrics.depth2Pct.total} · open ${s.bot.counts.open} · TWAP active ${s.twap.active} · KPI ${String(s.kpi.overall).toUpperCase()}`;
      } else if (cmd === '/pause') {
        if (sim.risk.locked) reply = 'Bot is killed — rearm before pausing/resuming.';
        else { sim.setBotPaused(true); reply = 'Bot paused — all MM orders cancelled.'; }
      } else if (cmd === '/resume') {
        if (sim.risk.locked) reply = 'Bot is killed — use /rearm first.';
        else { sim.setBotPaused(false); reply = 'Bot resumed — strategy will re-quote if limits allow.'; }
      } else if (cmd === '/kill') {
        const scope = ['bot', 'token', 'tenant', 'global'].includes(arg) ? arg : 'bot';
        sim.killSwitch(scope, { actor });
        reply = `Kill switch engaged at ${scope} scope — cancel-all latched. Use /rearm to clear.`;
      } else if (cmd === '/rearm') {
        const scope = arg || 'all';
        sim.rearmSwitch(scope, { actor });
        reply = `Rearm requested (${scope}). Bot state: ${sim.getSnapshot().bot.state}.`;
      } else if (cmd === '/twap' && arg === 'cancel' && parts[2]) {
        const job = sim.cancelTwap(parts[2], { actor });
        reply = `TWAP #${job.id} cancelled (${job.filledQty} TST filled).`;
      } else {
        reply = `Unknown command "${cmd}". Try /help.`;
      }
    } catch (err) {
      reply = `Command failed: ${err.message}`;
    }
    const alert = this._pushAlert('command', 'info', reply, t, { command: text });
    this._audit({ actor, simTime: t, action: 'telegram.command', target: cmd, before, after: { reply }, detail: { command: text } });
    return { reply, alert };
  }

  digest(sim, { actor = 'system', simTime = null } = {}) {
    const t = simTime === null ? sim.t : simTime;
    const s = sim.getSnapshot();
    const k = s.kpi;
    const text = `Daily digest ${new Date().toISOString().slice(0, 10)} · ${s.session.pair} · bot ${s.bot.state} · KPI ${String(k.overall).toUpperCase()} (spread ${k.status.spread}, depth ${k.status.depth}, volume ${k.status.volume}) · quote uptime ${s.metrics.quoteUptimePct}% · spread SLA ${s.metrics.spreadUptimePct}% (≤${s.metrics.spreadSlaBps} bps) · own depth ±2% $${s.metrics.depth2Pct.total} (${s.metrics.depthBands.p2.total.ownSharePct}% share) · 24h vol $${s.metrics.volume24h.totalQuote} (own ${s.metrics.volume24h.ownSharePct}%) · inventory drift ${(s.risk.inventory.deviationPp ?? 0).toFixed(1)}pp · open orders ${s.bot.counts.open} · TWAP active ${s.twap.active} · equity $${s.portfolio.equity}`;
    const alert = this._pushAlert('digest', k.overall === 'red' ? 'warn' : 'info', text, t);
    this._audit({ actor, simTime: t, action: 'digest.send', target: 'daily-digest', after: { kpi: k.overall } });
    return alert;
  }

  // ------------------------------------------------------------------ Client-signed band changes

  /** Canonical payload for a band-change signature: guarded keys present in the patch, sorted. */
  static bandPayload(patch) {
    const subset = {};
    for (const key of [...BAND_GUARDED_KEYS].sort()) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key)) subset[key] = patch[key];
    }
    return subset;
  }

  static bandMessage(patch, nonce, tenant = 'demo-tenant') {
    return `band-change:v1:${tenant}:${nonce}:${JSON.stringify(Platform.bandPayload(patch))}`;
  }

  bandMac(patch, nonce) {
    return crypto.createHmac('sha256', this.bandSigningKey)
      .update(Platform.bandMessage(patch, nonce, this.billing.tenant)).digest('hex');
  }

  /**
   * Verify a client signature over the guarded keys in `patch`.
   * Returns { ok, reason, nonce }. On success the nonce is consumed (single use).
   */
  verifyBandSignature(patch, signature, { now = Date.now() } = {}) {
    const nonce = signature && typeof signature.nonce === 'string' ? signature.nonce.trim() : '';
    const mac = signature && typeof signature.mac === 'string' ? signature.mac.trim().toLowerCase() : '';
    if (!nonce || nonce.length > 80) return { ok: false, reason: 'missing nonce', nonce };
    if (!/^[0-9a-f]{64}$/.test(mac)) return { ok: false, reason: 'malformed signature', nonce };
    // Expire nonces after 15 minutes and cap the replay cache.
    for (const [key, at] of this.bandNonces) {
      if (now - at > 15 * 60 * 1000) this.bandNonces.delete(key);
      else break;
    }
    if (this.bandNonces.has(nonce)) return { ok: false, reason: 'nonce already used (replay)', nonce };
    const expected = Buffer.from(this.bandMac(patch, nonce), 'hex');
    const given = Buffer.from(mac, 'hex');
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
      return { ok: false, reason: 'signature mismatch', nonce };
    }
    this.bandNonces.set(nonce, now);
    if (this.bandNonces.size > 500) {
      const oldest = this.bandNonces.keys().next().value;
      this.bandNonces.delete(oldest);
    }
    return { ok: true, reason: null, nonce };
  }

  // ------------------------------------------------------------------ API keys

  addKey(payload = {}, { simTime = 0, actor = 'operator' } = {}) {
    try {
      const record = this.vault.add(payload, { simTime });
      this._audit({
        actor, simTime, action: 'key.add', target: `key #${record.id}`,
        after: { id: record.id, label: record.label, prefix: record.prefix, permissions: record.permissions, whitelistedIps: record.whitelistedIps, status: record.status },
        detail: 'Secret sealed with AES-256-GCM envelope encryption; permissions trade/read only.',
      });
      if (this.settings.routing.keyEvents) {
        this._pushAlert('key', record.status === 'active' ? 'info' : 'warn', `API key added: ${record.prefix} (${record.label}) · permissions ${record.permissions.join('+')} · status ${record.status}`, simTime);
      }
      return record;
    } catch (err) {
      this._audit({
        actor, simTime, action: 'key.add.rejected', target: 'permission-check', after: { rejected: true },
        detail: err.message,
      });
      if (this.settings.routing.keyEvents) this._pushAlert('key', 'warn', `API key rejected by pre-check: ${err.message}`, simTime);
      throw err;
    }
  }

  testKey(id, { requestIp, signedRequest = true } = {}, { simTime = 0, actor = 'operator' } = {}) {
    try {
      const record = this.vault.test(id, { requestIp, signedRequest });
      this._audit({
        actor, simTime, action: 'key.test', target: `key #${record.id}`,
        before: { status: 'pending' }, after: { status: record.status, lastTestIp: record.lastTestIp, lastCheckAt: record.lastCheckAt },
        detail: record.lastCheckResult,
      });
      if (this.settings.routing.keyEvents) {
        this._pushAlert('key', 'info', `API key ${record.prefix} passed permission check + signed test from ${record.lastTestIp} → ACTIVE`, simTime);
      }
      return record;
    } catch (err) {
      const record = err.keyView || null;
      this._audit({
        actor, simTime, action: 'key.test.failed', target: `key #${Number(id)}`,
        after: record ? { status: record.status, lastTestIp: record.lastTestIp } : { failed: true },
        detail: err.message,
      });
      if (this.settings.routing.keyEvents) this._pushAlert('key', 'warn', `API key test failed: ${err.message}`, simTime);
      throw err;
    }
  }

  rotateKey(id, { simTime = 0, actor = 'operator' } = {}) {
    const before = this.vault.view(this.vault.get(id));
    let record;
    try {
      record = this.vault.rotate(id);
    } catch (err) {
      throw err;
    }
    this._audit({
      actor, simTime, action: 'key.rotate', target: `key #${record.id}`,
      before: { version: before?.version, status: before?.status },
      after: { version: record.version, status: record.status, prefix: record.prefix, rotatedAt: record.rotatedAt },
      detail: 'New data key + new sealed secret (never displayed). Signed test required again.',
    });
    if (this.settings.routing.keyEvents) {
      this._pushAlert('key', 'warn', `API key ${record.prefix} rotated to v${record.version} — signed test required before it can trade`, simTime);
    }
    return record;
  }

  revokeKey(id, { simTime = 0, actor = 'operator' } = {}) {
    const before = this.vault.view(this.vault.get(id));
    const record = this.vault.revoke(id);
    this._audit({
      actor, simTime, action: 'key.revoke', target: `key #${record.id}`,
      before: { status: before?.status }, after: { status: record.status, prefix: record.prefix, revokedAt: record.revokedAt },
    });
    if (this.settings.routing.keyEvents) {
      this._pushAlert('key', 'warn', `API key ${record.prefix} (${record.label}) revoked — no further use allowed`, simTime);
    }
    return record;
  }

  // ------------------------------------------------------------------ Billing + affiliate (mock)

  _currentPlan() {
    return PLANS.find((p) => p.id === this.billing.planId) || PLANS[1];
  }

  billingSetPlan(planId, { simTime = 0, actor = 'operator' } = {}) {
    const plan = PLANS.find((p) => p.id === planId);
    if (!plan) throw bad(`Unknown plan: ${planId}`);
    const before = { planId: this.billing.planId };
    if (plan.id === this.billing.planId) return { changed: false, plan };
    this.billing.planId = plan.id;
    const invoice = {
      id: `INV-${++this.invoiceSeq}`, planId: plan.id, planName: plan.name, amount: plan.priceMonthly,
      currency: 'USDT', status: 'unpaid', period: `Month ${this.billing.invoices.length + 1} (simulated)`,
      issuedAt: nowIso(), paidAt: null, affiliateCode: null, commission: 0,
    };
    this.billing.invoices.push(invoice);
    this._audit({ actor, simTime, action: 'billing.plan', target: this.billing.tenant, before, after: { planId: plan.id, invoiceId: invoice.id, amount: invoice.amount } });
    this._pushAlert('billing', 'info', `Mock invoice ${invoice.id} issued: ${plan.name} · $${plan.priceMonthly}/month (simulated, no payment rails)`, simTime);
    return { changed: true, plan, invoice };
  }

  billingPay(invoiceId, { simTime = 0, actor = 'operator' } = {}) {
    const invoices = this.billing.invoices;
    let invoice = invoiceId ? invoices.find((i) => i.id === invoiceId) : [...invoices].reverse().find((i) => i.status === 'unpaid');
    if (!invoice) throw bad(invoiceId ? `Unknown invoice: ${invoiceId}` : 'No unpaid invoices');
    if (invoice.status === 'paid') throw bad(`Invoice ${invoice.id} is already paid`);
    const before = { status: invoice.status };
    invoice.status = 'paid';
    invoice.paidAt = nowIso();
    let commission = 0;
    if (this.affiliate.attributed && this.affiliate.referredBy) {
      commission = round2((invoice.amount * this.affiliate.ratePct) / 100);
      invoice.affiliateCode = this.affiliate.referredBy;
      invoice.commission = commission;
      this.affiliate.commissions.push({
        invoiceId: invoice.id, code: this.affiliate.referredBy, amount: commission,
        invoiceAmount: invoice.amount, ratePct: this.affiliate.ratePct, paidAt: invoice.paidAt,
      });
      this.affiliate.totalCommission = round2(this.affiliate.totalCommission + commission);
    }
    this._audit({ actor, simTime, action: 'billing.pay', target: invoice.id, before, after: { status: 'paid', paidAt: invoice.paidAt, commission, affiliateCode: invoice.affiliateCode } });
    this._pushAlert('billing', 'info', `Mock invoice ${invoice.id} marked PAID ($${invoice.amount} ${invoice.currency})${commission > 0 ? ` · affiliate ${invoice.affiliateCode} earned $${commission} (${this.affiliate.ratePct}% recurring)` : ''}`, simTime);
    return invoice;
  }

  affiliateSet(code, { simTime = 0, actor = 'operator' } = {}) {
    const before = { attributed: this.affiliate.attributed, referredBy: this.affiliate.referredBy };
    let next = String(code ?? '').trim().toUpperCase();
    if (next && !/^[A-Z0-9-]{3,24}$/.test(next)) throw bad('Referral code must be 3–24 characters: A–Z, 0–9, hyphen');
    if (next === this.affiliate.code) next = ''; // cannot refer yourself
    this.affiliate.attributed = next.length > 0;
    this.affiliate.referredBy = next || null;
    this._audit({ actor, simTime, action: 'affiliate.attribution', target: this.billing.tenant, before, after: { attributed: this.affiliate.attributed, referredBy: this.affiliate.referredBy } });
    this._pushAlert('billing', 'info', next
      ? `Referral attribution set: ${next} earns ${this.affiliate.ratePct}% recurring on paid invoices (simulated affiliate program)`
      : 'Affiliate attribution cleared', simTime);
    return { ...this.affiliate, commissions: [...this.affiliate.commissions] };
  }

  snapshot() {
    const keys = this.vault.list();
    const plan = this._currentPlan();
    return {
      keys,
      keysSummary: {
        total: keys.length,
        active: keys.filter((k) => k.status === 'active').length,
        pending: keys.filter((k) => k.status === 'pending_ip' || k.status === 'pending_test').length,
        revoked: keys.filter((k) => k.status === 'revoked').length,
      },
      egressIps: EGRESS_IPS.map((e) => ({ ...e })),
      alerts: this.alerts.slice(-40).reverse().map((a) => ({ ...a })),
      alertCount: this.alerts.length,
      unreadAlerts: this.unreadCount(),
      settings: { ...this.settings, routing: { ...this.settings.routing } },
      billing: {
        tenant: this.billing.tenant,
        planId: plan.id,
        plan,
        plans: PLANS.map((p) => ({ ...p })),
        invoices: this.billing.invoices.slice(-12).reverse().map((i) => ({ ...i })),
      },
      affiliate: {
        ...this.affiliate,
        commissions: this.affiliate.commissions.slice(-20).reverse().map((c) => ({ ...c })),
      },
    };
  }
}
