import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { signBandPatch } from '../src/shared/bandSign.js';

async function withApp(fn, opts = {}) {
  const app = createApp({ autoStart: false, ...opts });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (body) => {
    const res = await fetch(`${base}/api/control`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const get = async (path) => {
    const res = await fetch(`${base}${path}`);
    return { status: res.status, headers: res.headers, body: await res.text() };
  };
  try {
    await fn({ app, base, post, get });
  } finally {
    app.stop();
    await new Promise((resolve) => app.server.close(resolve));
  }
}

const SIGN = async (base, patch) => {
  const meta = await (await fetch(`${base}/api/meta`)).json();
  return signBandPatch(patch, meta.bandAuth);
};

test('api v1: meta exposes templates, TWAP defaults, kill scopes and simulated band signing key', async () => {
  await withApp(async ({ get }) => {
    const meta = JSON.parse((await get('/api/meta')).body);
    assert.equal(meta.templates.length, 6);
    assert.ok(meta.templates.some((t) => t.id === 'defensive'));
    assert.equal(meta.twapDefaults.side, 'sell');
    assert.equal(meta.twapDefaults.maxVolumePct, 25);
    assert.deepEqual(meta.killScopes, ['bot', 'token', 'tenant', 'global']);
    assert.equal(meta.bandAuth.algorithm, 'HMAC-SHA256');
    assert.deepEqual(meta.bandAuth.guardedKeys, ['priceBandPct', 'bandAction']);
    assert.equal(typeof meta.bandAuth.signingKey, 'string');
    assert.ok(meta.bandAuth.signingKey.length >= 32);
    assert.equal(meta.bandAuth.tenant, 'demo-tenant');
    assert.match(meta.bandAuth.messageFormat, /band-change:v1/);
    // Existing editable config keys still exposed.
    assert.ok(meta.editableConfig.includes('priceBandPct'));
    assert.ok(meta.editableConfig.includes('kpiRuleMaxSpreadBps'));
    assert.ok(meta.editableConfig.includes('depthTarget1Pct'));
  });
});

test('api v1: price-band changes require a valid, single-use client signature (configure, template, reset)', async () => {
  await withApp(async ({ app, base, post, get }) => {
    // Non-band configure works without a signature.
    let r = await post({ action: 'configure', config: { targetSpreadBps: 34, depthShaperEnabled: true } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.changed.sort(), ['depthShaperEnabled', 'targetSpreadBps']);
    assert.equal(r.body.state.bot.params.targetSpreadBps, 34);

    // Band keys without a signature -> 403 + audit config.band.rejected.
    r = await post({ action: 'configure', config: { priceBandPct: 18 } });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /signature missing/i);
    assert.equal(app.snapshot().bot.params.priceBandPct, 22, 'rejected change must not apply');
    let audit = JSON.parse((await get('/api/audit?limit=20&type=config.band')).body);
    assert.equal(audit.entries[0].action, 'config.band.rejected');
    assert.deepEqual(audit.entries[0].after.keys, ['priceBandPct']);

    // Malformed signature -> 403.
    r = await post({ action: 'configure', config: { priceBandPct: 18 }, bandSignature: { nonce: 'n1', mac: 'zz' } });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /malformed signature/);
    // Wrong value with an otherwise valid signature -> 403 (signature mismatch).
    let sig = await SIGN(base, { priceBandPct: 18 });
    r = await post({ action: 'configure', config: { priceBandPct: 19 }, bandSignature: sig });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /signature mismatch/);
    // That failed attempt did not consume the nonce; the correctly signed patch succeeds.
    r = await post({ action: 'configure', config: { priceBandPct: 18, targetSpreadBps: 28 }, bandSignature: sig });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.changed.sort(), ['priceBandPct', 'targetSpreadBps']);
    assert.equal(r.body.state.bot.params.priceBandPct, 18);
    // Replaying the same nonce -> 403 (replay).
    r = await post({ action: 'configure', config: { priceBandPct: 18 }, bandSignature: sig });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /replay/);
    // Band action changes are guarded the same way.
    r = await post({ action: 'configure', config: { bandAction: 'widen' } });
    assert.equal(r.status, 403);
    sig = await SIGN(base, { bandAction: 'widen', priceBandPct: 20 });
    r = await post({ action: 'configure', config: { bandAction: 'widen', priceBandPct: 20 }, bandSignature: sig });
    assert.equal(r.status, 200);
    assert.equal(r.body.state.bot.params.bandAction, 'widen');

    audit = JSON.parse((await get('/api/audit?limit=50&type=config.band')).body);
    assert.ok(audit.entries.filter((e) => e.action === 'config.band.signed').length >= 2);
    const signed = audit.entries.find((e) => e.action === 'config.band.signed');
    assert.equal(signed.actor, 'client');
    assert.ok(signed.after.nonce && signed.after.values);
    assert.equal(audit.entries.some((e) => e.action === 'config.band.signed' && e.after.values.priceBandPct === 19), false);

    // Templates always touch guarded keys: unsigned -> 403, signed -> applied + ticket.
    r = await post({ action: 'apply-template', id: 'defensive' });
    assert.equal(r.status, 403);
    r = await post({ action: 'apply-template', id: 'does-not-exist' });
    assert.equal(r.status, 400);
    const tplMeta = JSON.parse((await get('/api/meta')).body).templates.find((t) => t.id === 'defensive');
    sig = await SIGN(base, tplMeta.changes);
    r = await post({ action: 'apply-template', id: 'defensive', bandSignature: sig });
    assert.equal(r.status, 200);
    assert.equal(r.body.template.id, 'defensive');
    assert.ok(r.body.changed.length >= 8);
    assert.equal(r.body.twapTicket, null);
    assert.equal(r.body.state.bot.params.priceBandPct, 18);
    assert.equal(r.body.state.bot.params.bandAction, 'one_sided');
    assert.equal(r.body.state.bot.params.maxDailyDrawdownPct, 8);
    // TWAP templates return a prefill ticket but never auto-start a job.
    const tplMetaTwap = JSON.parse((await get('/api/meta')).body).templates.find((t) => t.id === 'treasury_twap');
    sig = await SIGN(base, tplMetaTwap.changes);
    r = await post({ action: 'apply-template', id: 'treasury_twap', bandSignature: sig });
    assert.equal(r.status, 200);
    assert.equal(r.body.twapTicket.side, 'sell');
    assert.equal(r.body.twapTicket.totalQty, 500);
    assert.equal(r.body.state.twap.jobs.length, 0, 'template ticket is prefill-only');
    audit = JSON.parse((await get('/api/audit?limit=20&type=template')).body);
    assert.equal(audit.entries[0].action, 'template.apply');
    assert.equal(audit.entries[0].target, 'treasury_twap');

    // Reset with band keys in config requires a signature and keeps platform/audit state across resets.
    const auditCountBefore = app.audit.size;
    r = await post({ action: 'reset', seed: 5, config: { priceBandPct: 16 } });
    assert.equal(r.status, 403);
    sig = await SIGN(base, { priceBandPct: 16 });
    r = await post({ action: 'reset', seed: 5, config: { priceBandPct: 16 }, bandSignature: sig });
    assert.equal(r.status, 200);
    assert.equal(r.body.state.bot.params.priceBandPct, 16);
    assert.equal(r.body.state.session.seed, 5);
    // Reset without band keys needs no signature and the audit log survives.
    r = await post({ action: 'reset', seed: 7, config: { targetSpreadBps: 26 } });
    assert.equal(r.status, 200);
    assert.equal(r.body.state.bot.params.targetSpreadBps, 26);
    assert.ok(app.audit.size >= auditCountBefore, 'audit log persists across resets');
    const rejected = JSON.parse((await get('/api/audit?limit=100&type=config.band.rejected')).body);
    assert.ok(rejected.entries.some((e) => e.target === 'reset'));
    assert.equal(rejected.entries[0].actor, 'api');
  });
});

test('api v1: kill-switch scopes, feed faults, TWAP tickets and the local watchdog over HTTP', async () => {
  await withApp(async ({ app, post, get }) => {
    app.tickOnce(); app.tickOnce();
    assert.ok(app.getSim().book.countOwner('mm') > 0);

    // Invalid scopes rejected.
    let r = await post({ action: 'kill-switch', scope: 'universe' });
    assert.equal(r.status, 400);
    r = await post({ action: 'rearm-switch', scope: 'universe' });
    assert.equal(r.status, 400);

    // Kill at tenant scope: cancel-all then latch.
    r = await post({ action: 'kill-switch', scope: 'tenant', actor: 'alice' });
    assert.equal(r.status, 200);
    assert.equal(r.body.scope, 'tenant');
    assert.equal(r.body.state.bot.state, 'KILLED');
    assert.equal(r.body.state.risk.killSwitch.scopes.tenant, true);
    assert.equal(app.getSim().book.countOwner('mm'), 0);
    // Rearm wrong scope keeps it killed; rearm tenant resumes.
    r = await post({ action: 'rearm-switch', scope: 'bot' });
    assert.equal(r.body.state.bot.state, 'KILLED');
    r = await post({ action: 'rearm-switch', scope: 'tenant', actor: 'alice' });
    assert.equal(r.status, 200);
    assert.notEqual(r.body.state.bot.state, 'KILLED');
    app.tickOnce(); app.tickOnce();
    assert.ok(app.getSim().book.countOwner('mm') > 0);

    // Feed fault drill -> halted; clear -> resumes.
    r = await post({ action: 'feed-fault', fault: { wsDown: true } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.changed, ['wsDown']);
    app.tickOnce();
    assert.equal(app.snapshot().bot.state, 'HALTED');
    assert.equal(app.snapshot().risk.dataGuard.active, true);
    r = await post({ action: 'feed-fault', fault: { wsDown: false } });
    assert.equal(r.status, 200);
    app.tickOnce();
    assert.notEqual(app.snapshot().bot.state, 'HALTED');
    // Plain body form also accepted; empty change returns [].
    r = await post({ action: 'feed-fault', clockSkewMs: 5000 });
    assert.deepEqual(r.body.changed, ['clockSkewMs']);
    assert.equal(r.body.state.bot.state, 'HALTED');
    r = await post({ action: 'feed-fault', clockSkewMs: 5000 });
    assert.deepEqual(r.body.changed, []);
    // Clear the drill so the bot (and TWAP) can quote again.
    r = await post({ action: 'feed-fault', clockSkewMs: 0 });
    assert.deepEqual(r.body.changed, ['clockSkewMs']);
    assert.notEqual(r.body.state.bot.state, 'HALTED');

    // TWAP start via control; invalid ticket -> 400 with a clear message.
    r = await post({ action: 'twap-start', twap: { side: 'buy', totalQuote: 0 } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /TWAP buy total USDT must be at least 1 USDT/);
    r = await post({ action: 'twap-start', twap: { side: 'sell', totalQty: 40, durationMs: 20000, maxVolumePct: 0, label: 'Treasury' }, actor: 'treasury' });
    assert.equal(r.status, 200);
    assert.equal(r.body.job.id, 1);
    assert.equal(r.body.job.side, 'sell');
    assert.equal(r.body.state.twap.active, 1);
    app.tickOnce(); app.tickOnce();
    assert.ok(app.getSim().book.ordersByOwner('mm').some((o) => o.tag === 'twap' && o.jobId === 1));
    r = await post({ action: 'twap-cancel', id: 1 });
    assert.equal(r.status, 200);
    assert.equal(r.body.job.status, 'cancelled');
    r = await post({ action: 'twap-cancel', id: 1 });
    assert.equal(r.status, 400);
    r = await post({ action: 'twap-cancel' });
    assert.equal(r.status, 400);

    // Watchdog: fault with immediate trigger cancels all and is audited.
    app.tickOnce();
    assert.ok(app.getSim().book.countOwner('mm') > 0);
    r = await post({ action: 'watchdog-fault', enabled: true, immediate: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.triggered, true);
    assert.equal(r.body.state.watchdog.triggered, true);
    assert.equal(r.body.state.watchdog.fault, true);
    assert.equal(app.getSim().book.countOwner('mm'), 0, 'watchdog cancel-all clears the book');
    const wdAudit = JSON.parse((await get('/api/audit?limit=20&type=watchdog')).body);
    assert.equal(wdAudit.entries[0].action, 'watchdog.cancel-all');
    assert.equal(wdAudit.entries[0].actor, 'watchdog-sim');
    // While the fault persists the engine is frozen: heartbeats are withheld, it cannot re-quote
    // after the cancel-all, and the switch does not re-fire.
    const ticksBefore = app.getSim().tick;
    const beatsBefore = app.runtime.watchdog.beats;
    app.tickOnce();
    assert.equal(app.getSim().tick, ticksBefore, 'frozen engine does not step during the drill');
    assert.equal(app.runtime.watchdog.beats, beatsBefore, 'frozen engine withholds heartbeats');
    assert.equal(app.getSim().book.countOwner('mm'), 0, 'no re-quoting after watchdog cancel-all');
    const h1 = JSON.parse((await get('/api/health')).body);
    assert.equal(h1.watchdog.fault, true);
    assert.equal(h1.watchdog.triggered, true);
    assert.equal(app.checkWatchdog(Date.now() + 999999), false, 'already triggered: no duplicate cancel-all');
    // Clearing the fault restores heartbeats and allows quoting again.
    r = await post({ action: 'watchdog-fault', enabled: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.state.watchdog.triggered, false);
    assert.equal(r.body.state.watchdog.fault, false);
    app.tickOnce(); app.tickOnce();
    const h2 = JSON.parse((await get('/api/health')).body);
    assert.equal(h2.watchdog.beats > h1.watchdog.beats, true);
    assert.ok(app.getSim().book.countOwner('mm') > 0, 'quoting resumes after the watchdog is rearmed');

    // Missed heartbeat (real wall-clock) triggers via checkWatchdog(now).
    app.runtime.watchdog.lastBeatWall = Date.now() - 5000;
    assert.equal(app.checkWatchdog(), true);
    assert.equal(app.runtime.watchdog.triggered, true);
    assert.match(app.runtime.watchdog.triggeredReason, /heartbeat missed/);
    assert.equal(app.getSim().book.countOwner('mm'), 0);

    // Disabled watchdog never fires.
    app.runtime.watchdog.enabled = false;
    app.runtime.watchdog.triggered = false;
    app.runtime.watchdog.lastBeatWall = Date.now() - 99999;
    assert.equal(app.checkWatchdog(), false);
  });
});

test('api v1: API key onboarding, simulated Telegram alerts/commands, billing and affiliate via control API', async () => {
  await withApp(async ({ app, post, get }) => {
    // --- API keys: dangerous permissions rejected before storage, response carries no secret.
    const secret = 'top-secret-value-never-shown-987';
    let r = await post({ action: 'key-add', key: { label: 'Bad', apiKey: 'bad_key_123456', secret, permissions: ['read', 'withdraw'], whitelistedIps: ['203.0.113.10', '203.0.113.20'] } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /withdraw/);
    r = await post({ action: 'key-add', key: { label: 'Bad', apiKey: 'bad_key_123456', secret, permissions: ['trade', 'transfer'], whitelistedIps: ['203.0.113.10'] } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /transfer/);
    assert.equal(app.snapshot().platform.keys.length, 0, 'rejected keys are never stored');
    assert.ok(!JSON.stringify(r.body).includes(secret));

    r = await post({ action: 'key-add', key: { label: 'Ops key', venue: 'Simulated venue', apiKey: 'ops_key_7f3a9c21', secret, permissions: ['trade', 'read'], whitelistedIps: ['203.0.113.10', '203.0.113.20'] }, actor: 'alice' });
    assert.equal(r.status, 200);
    assert.equal(r.body.key.prefix, 'ops_ke…');
    assert.equal(r.body.key.status, 'pending_test');
    assert.ok(!JSON.stringify(r.body).includes(secret), 'secret must never be returned');
    assert.ok(!JSON.stringify(r.body).includes('ops_key_7f3a9c21'), 'full key must never be returned');
    const keyId = r.body.key.id;

    // Test from a non-whitelisted IP fails -> 400 with key view attached to state.
    r = await post({ action: 'key-test', id: keyId, requestIp: '203.0.113.99' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /not whitelisted/);
    assert.equal(app.snapshot().platform.keys[0].status, 'pending_test');
    assert.match(app.snapshot().platform.keys[0].lastCheckResult, /not whitelisted/);
    // Unsigned test request fails.
    r = await post({ action: 'key-test', id: keyId, requestIp: '203.0.113.10', signedRequest: false });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Signed test request/);
    // Valid signed test from a whitelisted IP activates the key.
    r = await post({ action: 'key-test', id: keyId, requestIp: '203.0.113.10' });
    assert.equal(r.status, 200);
    assert.equal(r.body.key.status, 'active');
    assert.equal(r.body.key.lastTestIp, '203.0.113.10');

    // Rotate -> pending_test again, version 2, tested from second IP, then revoke.
    r = await post({ action: 'key-rotate', id: keyId });
    assert.equal(r.status, 200);
    assert.equal(r.body.key.version, 2);
    assert.equal(r.body.key.status, 'pending_test');
    r = await post({ action: 'key-test', id: keyId, requestIp: '203.0.113.20' });
    assert.equal(r.body.key.status, 'active');
    r = await post({ action: 'key-revoke', id: keyId });
    assert.equal(r.status, 200);
    assert.equal(r.body.key.status, 'revoked');
    r = await post({ action: 'key-test', id: keyId });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /revoked/);
    r = await post({ action: 'key-rotate', id: keyId });
    assert.equal(r.status, 400);

    const audit = JSON.parse((await get('/api/audit?limit=100&type=key.')).body);
    const actions = audit.entries.map((e) => e.action);
    for (const a of ['key.add.rejected', 'key.add', 'key.test.failed', 'key.test', 'key.rotate', 'key.revoke']) {
      assert.ok(actions.includes(a), `audit should include ${a}`);
    }
    let state = JSON.parse((await get('/api/state')).body);
    assert.equal(state.platform.keysSummary.total, 1);
    assert.equal(state.platform.keysSummary.active, 0);
    assert.equal(state.platform.keysSummary.revoked, 1);
    assert.equal(state.platform.egressIps.length, 2);
    assert.ok(!JSON.stringify(state).includes(secret), 'snapshot must never contain key secrets');
    assert.ok(state.platform.alerts.some((a) => a.kind === 'key' && /revoked/i.test(a.text)));
    assert.ok(state.platform.unreadAlerts > 0);

    // --- Alerts: settings, mark read, simulated command, digest.
    r = await post({ action: 'alert-settings', settings: { telegramLinked: true, chatId: 'sim:ops-room', routing: { fills: false, risk: true, digest: true, keyEvents: true, reports: true } } });
    assert.equal(r.status, 200);
    assert.equal(r.body.changed, true);
    assert.equal(r.body.state.platform.settings.chatId, 'sim:ops-room');
    r = await post({ action: 'alert-settings', settings: { telegramLinked: true, chatId: 'sim:ops-room', routing: { fills: false, risk: true, digest: true, keyEvents: true, reports: true } } });
    assert.equal(r.body.changed, false);

    r = await post({ action: 'alert-read', actor: 'alice' });
    assert.equal(r.status, 200);
    assert.ok(r.body.marked > 0);
    assert.equal(r.body.state.platform.unreadAlerts, 0);

    r = await post({ action: 'alert-command', command: '/status' });
    assert.equal(r.status, 200);
    assert.match(r.body.reply, /State /);
    r = await post({ action: 'alert-command', command: 'status' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /start with/);
    r = await post({ action: 'alert-command', command: '/pause' });
    assert.match(r.body.reply, /paused|Paused/i);
    assert.equal(app.snapshot().bot.state, 'PAUSED');
    await post({ action: 'alert-command', command: '/resume' });
    assert.notEqual(app.snapshot().bot.state, 'PAUSED');
    r = await post({ action: 'alert-command', command: '/kill token' });
    assert.equal(app.snapshot().bot.state, 'KILLED');
    assert.equal(app.snapshot().risk.killSwitch.scopes.token, true);
    await post({ action: 'alert-command', command: '/rearm all' });
    assert.notEqual(app.snapshot().bot.state, 'KILLED');
    r = await post({ action: 'alert-command', command: '/help' });
    assert.match(r.body.reply, /\/kill/);

    r = await post({ action: 'alert-digest', actor: 'alice' });
    assert.equal(r.status, 200);
    assert.match(r.body.alert.kind, /digest/);
    assert.match(r.body.alert.text, /digest/i);
    const alertAudit = JSON.parse((await get('/api/audit?limit=100&type=telegram')).body);
    assert.ok(alertAudit.entries.length >= 3);
    assert.equal(alertAudit.entries[0].actor, 'telegram-sim');

    // --- Billing + affiliate.
    state = JSON.parse((await get('/api/state')).body);
    assert.equal(state.platform.billing.planId, 'managed-starter');
    const firstInvoice = state.platform.billing.invoices[0];
    assert.equal(firstInvoice.status, 'unpaid');

    r = await post({ action: 'affiliate-set', code: 'partner-x' });
    assert.equal(r.status, 200);
    assert.equal(r.body.affiliate.referredBy, 'PARTNER-X');
    assert.equal(r.body.affiliate.ratePct, 20);
    r = await post({ action: 'affiliate-set', code: 'x' });
    assert.equal(r.status, 400);
    r = await post({ action: 'billing-set-plan', planId: 'nope' });
    assert.equal(r.status, 400);
    r = await post({ action: 'billing-set-plan', planId: 'managed-growth' });
    assert.equal(r.status, 200);
    assert.equal(r.body.invoice.amount, 5000);
    const invId = r.body.invoice.id;
    r = await post({ action: 'billing-pay', invoiceId: invId });
    assert.equal(r.status, 200);
    assert.equal(r.body.invoice.status, 'paid');
    assert.equal(r.body.invoice.commission, 1000);
    assert.equal(r.body.state.platform.affiliate.totalCommission, 1000);
    r = await post({ action: 'billing-pay', invoiceId: invId });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /already paid/);
    r = await post({ action: 'billing-pay', invoiceId: 'INV-9' });
    assert.equal(r.status, 400);
    const billAudit = JSON.parse((await get('/api/audit?limit=100&type=billing')).body);
    assert.ok(billAudit.entries.some((e) => e.action === 'billing.plan'));
    assert.ok(billAudit.entries.some((e) => e.action === 'billing.pay'));
    assert.ok(JSON.parse((await get('/api/audit?limit=20&type=affiliate')).body).entries.some((e) => e.action === 'affiliate.attribution'));

    // Watchdog heartbeat info and SSE payload contain the platform + watchdog sections.
    const health = JSON.parse((await get('/api/health')).body);
    assert.equal(health.ok, true);
    assert.equal(typeof health.watchdog.beats, 'number');
  });
});

test('api v1: reports CSV/HTML, audit filtering and report validation', async () => {
  await withApp(async ({ app, base, post, get }) => {
    app.tickOnce(); app.tickOnce();
    await post({ action: 'twap-start', twap: { side: 'sell', totalQty: 30, durationMs: 10000 } });
    app.tickOnce();

    for (const period of ['weekly', 'monthly']) {
      const csv = await get(`/api/reports/${period}.csv`);
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get('content-type'), /text\/csv/);
      assert.match(csv.headers.get('content-disposition'), new RegExp(`attachment; filename="ladderlab-${period}-`));
      assert.equal(csv.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(csv.body.startsWith('section,metric,value,unit_or_note\r\n'));
      assert.match(csv.body, new RegExp(`report,type,${period === 'weekly' ? 'Weekly report' : 'Monthly review'}`));
      assert.match(csv.body, /depth,±1%_total_usdt,/);
      assert.match(csv.body, /kpi,overall,(green|amber|red)/);
      assert.match(csv.body, /twap,job_1_sell,/);

      const html = await get(`/api/reports/${period}.html`);
      assert.equal(html.status, 200);
      assert.match(html.headers.get('content-type'), /text\/html/);
      assert.match(html.headers.get('content-disposition'), /^inline;/);
      assert.ok(html.body.startsWith('<!doctype html>'));
      assert.match(html.body, new RegExp(`${period === 'weekly' ? 'Weekly report' : 'Monthly review'} — TST\\/USDT`));
      assert.match(html.body, /@media print/);
      assert.ok(!html.body.includes('<script'), 'report HTML must not contain scripts');
    }

    // Unknown periods and formats are not served by the report route.
    assert.equal((await get('/api/reports/yearly.csv')).status, 404);
    assert.equal((await get('/api/reports/weekly.pdf')).status, 404);

    // Audit endpoint: type prefix filter, limit clamp, newest first, metadata.
    const all = JSON.parse((await get('/api/audit?limit=5')).body);
    assert.equal(all.ok, true);
    assert.equal(all.entries.length, Math.min(5, all.total));
    assert.ok(all.total >= 2);
    assert.equal(all.filter, null);
    assert.ok(all.entries[0].id > all.entries[all.entries.length - 1].id);
    const twap = JSON.parse((await get('/api/audit?limit=20&type=twap')).body);
    assert.ok(twap.entries.length >= 1);
    assert.ok(twap.entries.every((e) => e.action.startsWith('twap')));
    assert.equal(twap.filter, 'twap');
    const clamped = JSON.parse((await get('/api/audit?limit=99999')).body);
    assert.ok(clamped.entries.length <= 500);
    const empty = JSON.parse((await get('/api/audit?limit=10&type=nothing.matches')).body);
    assert.equal(empty.entries.length, 0);
    // SSE initial event still carries the full V1 snapshot shape.
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/stream`, { signal: ctrl.signal });
    const reader = res.body.getReader();
    let buf = '';
    while (!buf.includes('event: state')) {
      const { value } = await reader.read();
      buf += Buffer.from(value).toString('utf8');
    }
    ctrl.abort();
    const line = buf.split('\n').find((l) => l.startsWith('data: '));
    const snap = JSON.parse(line.slice(6));
    for (const key of ['platform', 'watchdog', 'reference', 'feed', 'kpi', 'twap', 'audit', 'risk', 'metrics']) {
      assert.ok(snap[key] !== undefined, `SSE snapshot should include ${key}`);
    }
    assert.ok(snap.platform.billing && snap.platform.settings && Array.isArray(snap.platform.keys));
    assert.ok(snap.metrics.depthBands && snap.metrics.volume24h && snap.metrics.pnlAttribution);
  });
});
