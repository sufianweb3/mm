import test from 'node:test';
import assert from 'node:assert/strict';

import { SecretVault, EGRESS_IPS } from '../src/platform/vault.js';
import { Platform, PLANS, BAND_GUARDED_KEYS } from '../src/platform/platform.js';
import { buildReport, reportToCsv, reportToHtml, REPORT_PERIODS } from '../src/platform/reports.js';
import { AuditLog } from '../src/engine/audit.js';
import { Simulation } from '../src/engine/simulation.js';
import { TEMPLATES, getTemplate } from '../src/shared/templates.js';
import { createApp } from '../src/app.js';

const throwsStatus = (fn, pattern) => {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, 'expected an error');
  if (pattern) assert.match(err.message, pattern);
  return err;
};

// ------------------------------------------------------------------ Vault

test('vault: trade-only keys, permission rejection, envelope encryption, IP onboarding, rotate and revoke', () => {
  const vault = new SecretVault();
  assert.deepEqual(EGRESS_IPS.map((e) => e.ip), ['203.0.113.10', '203.0.113.20']);

  // Rejections happen before anything is stored.
  throwsStatus(() => vault.add({ label: 'bad', apiKey: 'abcd1234efgh', secret: 'super-secret-1', permissions: ['read', 'withdraw'], whitelistedIps: ['203.0.113.10', '203.0.113.20'] }), /withdraw/);
  throwsStatus(() => vault.add({ label: 'bad', apiKey: 'abcd1234efgh', secret: 'super-secret-1', permissions: ['trade', 'transfer'], whitelistedIps: ['203.0.113.10'] }), /transfer/);
  throwsStatus(() => vault.add({ label: 'bad', apiKey: 'abcd1234efgh', secret: 'super-secret-1', permissions: ['trade', 'admin'], whitelistedIps: ['203.0.113.10'] }), /unsupported permission/);
  throwsStatus(() => vault.add({ label: 'bad', apiKey: 'abcd1234efgh', secret: 'super-secret-1', permissions: ['read'], whitelistedIps: ['203.0.113.10'] }), /trade permission is required/);
  throwsStatus(() => vault.add({ label: 'bad', apiKey: 'short', secret: 'super-secret-1', permissions: ['trade'], whitelistedIps: ['203.0.113.10'] }), /at least 8/);
  throwsStatus(() => vault.add({ label: 'bad', apiKey: 'abcd1234efgh', secret: 'short', permissions: ['trade'], whitelistedIps: ['203.0.113.10'] }), /at least 8/);
  throwsStatus(() => vault.add({ label: 'bad', apiKey: 'abcd1234efgh', secret: 'super-secret-1', permissions: ['trade'], whitelistedIps: ['not-an-ip'] }), /whitelisted IP/);
  assert.equal(vault.list().length, 0, 'no rejected key may be stored');

  // One IP -> pending_ip; both IPs -> pending_test.
  const partial = vault.add({ label: 'Partial', apiKey: 'partial12345', secret: 'partial-secret-1', permissions: ['trade'], whitelistedIps: ['203.0.113.10'] });
  assert.equal(partial.status, 'pending_ip');
  assert.match(partial.statusReason, /203\.0\.113\.20/);
  const err = throwsStatus(() => vault.test(partial.id, { requestIp: '203.0.113.10' }), /missing egress IPs/);
  assert.equal(err.statusCode, 400);

  const secret = 'very-private-secret-value-123';
  const added = vault.add({
    label: 'Primary bot key', venue: 'Simulated venue', apiKey: 'sim_trade_7f3a9c21', secret,
    permissions: ['trade', 'read'], whitelistedIps: ['203.0.113.10', '203.0.113.20'],
  });
  assert.equal(added.status, 'pending_test');
  assert.equal(added.prefix, 'sim_tr…');
  assert.deepEqual(added.permissions, ['read', 'trade']);
  assert.equal(added.version, 1);
  assert.equal(added.encryption.alg, 'AES-256-GCM envelope');
  assert.equal(added.encryption.wrappedDataKey, true);
  assert.equal(added.encryption.readable, false);
  assert.equal(added.kmsKeyId, undefined, 'KMS master key id is not in the public key view');

  // No read-back: the public view never carries the plaintext, and the raw record is encrypted.
  const viewText = JSON.stringify(added);
  assert.ok(!viewText.includes(secret), 'view must never include the secret');
  assert.ok(!viewText.includes('very-private'), 'view must never include the secret');
  const raw = vault.get(added.id);
  assert.ok(!JSON.stringify(raw).includes(secret), 'record must not store the secret in plaintext');
  assert.equal(raw.secretEnc.alg, 'aes-256-gcm');
  assert.ok(raw.wrappedDataKey.ciphertext.length > 0);
  assert.ok(!raw.secretEnc.ciphertext.includes(Buffer.from(secret, 'utf8').toString('base64')));
  assert.equal(vault._canDecrypt(raw), true, 'sealed secret round-trips through the simulated KMS');
  assert.equal(vault.list().length, 2);
  assert.ok(!JSON.stringify(vault.list()).includes(secret));

  // Wrong request IP is rejected; whitelisted IP passes and activates the key.
  throwsStatus(() => vault.test(added.id, { requestIp: '203.0.113.99' }), /not whitelisted/);
  assert.equal(vault.get(added.id).status, 'pending_test');
  throwsStatus(() => vault.test(added.id, { requestIp: '203.0.113.10', signedRequest: false }), /Signed test request/);
  const active = vault.test(added.id, { requestIp: '203.0.113.10' });
  assert.equal(active.status, 'active');
  assert.equal(active.lastTestIp, '203.0.113.10');
  assert.match(active.lastCheckResult, /Signed test OK from 203\.0\.113\.10/);
  assert.equal(active.permissions.includes('withdraw'), false);

  // Rotate: new sealed secret (never shown), version increments, test required again.
  const oldCipher = raw.secretEnc.ciphertext;
  const oldWrapped = raw.wrappedDataKey.ciphertext;
  const rotated = vault.rotate(added.id);
  assert.equal(rotated.version, 2);
  assert.equal(rotated.status, 'pending_test');
  assert.ok(!JSON.stringify(rotated).includes(secret));
  assert.equal(vault._canDecrypt(vault.get(added.id)), true);
  assert.notEqual(vault.get(added.id).secretEnc.ciphertext, oldCipher);
  assert.notEqual(vault.get(added.id).wrappedDataKey.ciphertext, oldWrapped);
  assert.equal(vault._decrypt(vault._unwrapDataKey(vault.get(added.id)), vault.get(added.id).secretEnc).length > 0, true);
  const reactivated = vault.test(added.id, { requestIp: '203.0.113.20' });
  assert.equal(reactivated.status, 'active');
  assert.equal(reactivated.lastTestIp, '203.0.113.20');

  // Revoke: terminal state, key material overwritten.
  const revoked = vault.revoke(added.id);
  assert.equal(revoked.status, 'revoked');
  assert.equal(vault._canDecrypt(vault.get(added.id)), false, 'revoked key material can no longer be decrypted');
  throwsStatus(() => vault.rotate(added.id), /revoked/);
  throwsStatus(() => vault.test(added.id), /revoked/);
  assert.equal(vault.revoke(added.id).status, 'revoked');
  throwsStatus(() => vault.rotate(9999), /Unknown API key/);
  throwsStatus(() => vault.test(9999), /Unknown API key/);
});

// ------------------------------------------------------------------ Platform keys + alerts + audit

test('platform: key lifecycle writes audit entries and alerts without leaking secrets', () => {
  const audit = new AuditLog();
  const platform = new Platform({ audit });
  const secret = 'platform-secret-should-never-leak';
  const key = platform.addKey({
    label: 'Ops key', apiKey: 'ops_key_abcdef12', secret, permissions: ['read', 'trade'],
    whitelistedIps: ['203.0.113.10', '203.0.113.20'],
  }, { simTime: 100 });
  assert.equal(key.status, 'pending_test');
  assert.equal(key.prefix, 'ops_ke…');
  assert.ok(platform.alerts.some((a) => a.kind === 'key' && /API key added/.test(a.text)));

  throwsStatus(() => platform.addKey({ label: 'Withdraw key', apiKey: 'bad_key_12345', secret: 'another-secret-1', permissions: ['withdraw', 'trade'], whitelistedIps: ['203.0.113.10'] }));
  assert.ok(platform.alerts.some((a) => a.kind === 'key' && /rejected/.test(a.text)));
  assert.ok(audit.list({ limit: 50 }).some((e) => e.action === 'key.add.rejected'));

  const active = platform.testKey(key.id, { requestIp: '203.0.113.10' }, { simTime: 200 });
  assert.equal(active.status, 'active');
  throwsStatus(() => platform.testKey(key.id, { requestIp: '203.0.113.99' }, { simTime: 210 }), /not whitelisted/);
  const rotated = platform.rotateKey(key.id, { simTime: 300 });
  assert.equal(rotated.version, 2);
  assert.equal(rotated.status, 'pending_test');
  const revoked = platform.revokeKey(key.id, { simTime: 400 });
  assert.equal(revoked.status, 'revoked');

  const actions = audit.list({ limit: 100 }).map((e) => e.action);
  for (const expected of ['key.add', 'key.add.rejected', 'key.test', 'key.test.failed', 'key.rotate', 'key.revoke']) {
    assert.ok(actions.includes(expected), `audit should contain ${expected}`);
  }
  const entry = audit.list({ limit: 100, type: 'key.rotate' })[0];
  assert.equal(entry.before.version, 1);
  assert.equal(entry.after.version, 2);
  assert.match(entry.actor, /operator/);

  // Nothing secret reaches audit, alerts or the public snapshot.
  const dump = JSON.stringify({ audit: audit.list({ limit: 200 }), alerts: platform.alerts, snap: platform.snapshot() });
  assert.ok(!dump.includes(secret), 'secret leaked into platform output');
  assert.ok(!dump.includes('another-secret-1'), 'rejected secret leaked');
  assert.ok(!dump.includes('ops_key_abcdef12'), 'never expose the full API key');
  assert.equal(audit.list({ limit: 50, type: 'key' }).length >= 6, true);
  const snap = platform.snapshot();
  assert.equal(snap.keysSummary.total, 1);
  assert.equal(snap.keysSummary.revoked, 1);
  assert.equal(snap.egressIps.length, 2);
  assert.equal(snap.unreadAlerts > 0, true);
  const marked = platform.markAlertsRead({ simTime: 500 });
  assert.equal(marked > 0, true);
  assert.equal(platform.unreadCount(), 0);
  assert.ok(audit.list({ limit: 20 }).some((e) => e.action === 'alerts.read'));
});

test('platform: alert routing settings, simulated commands, digest and outbox lifecycle', () => {
  const audit = new AuditLog();
  const platform = new Platform({ audit });
  const sim = new Simulation({ seed: 11 });
  sim.step();

  // Routing: fills off by default, risk on; settings change is audited.
  const before = platform.alerts.length;
  platform.handleEngineEvent({ kind: 'event', event: { level: 'info', type: 'fill', text: 'fill happened', t: 100 } });
  assert.equal(platform.alerts.length, before);
  const risk = platform.handleEngineEvent({ kind: 'event', event: { level: 'warn', type: 'risk', text: 'breaker tripped', t: 200 } });
  assert.equal(risk.kind, 'risk');
  assert.equal(risk.level, 'warn');
  assert.equal(platform.alerts.length, before + 1);
  const upd = platform.updateSettings({ telegramLinked: true, chatId: 'sim:ops-room', routing: { fills: true, risk: true, digest: true, keyEvents: false, reports: false } }, { simTime: 300 });
  assert.equal(upd.changed, true);
  assert.equal(platform.settings.chatId, 'sim:ops-room');
  assert.equal(platform.settings.routing.fills, true);
  assert.ok(audit.list({ limit: 10 }).some((e) => e.action === 'settings.alerts' && e.after.routing.fills === true));
  const fillAlert = platform.handleEngineEvent({ kind: 'event', event: { level: 'info', type: 'fill', text: 'TWAP fill', t: 310 } });
  assert.equal(fillAlert.kind, 'fill');
  assert.equal(platform.updateSettings({ chatId: 'sim:ops-room' }).changed, false, 'identical settings are not re-audited');
  // Non-event payloads are ignored.
  assert.equal(platform.handleEngineEvent(null), null);
  assert.equal(platform.handleEngineEvent({ kind: 'other' }), null);

  // Commands.
  const help = platform.command(sim, '/help', { simTime: 400 });
  assert.match(help.reply, /\/kill <bot\|token\|tenant\|global>/);
  const status = platform.command(sim, '/status', { simTime: 410 });
  assert.match(status.reply, /State ACTIVE/);
  assert.match(status.reply, /KPI /);
  platform.command(sim, '/pause', { simTime: 420 });
  assert.equal(sim.risk.userPaused, true);
  assert.match(platform.command(sim, '/status', { simTime: 421 }).reply, /State PAUSED/);
  platform.command(sim, '/resume', { simTime: 430 });
  assert.equal(sim.risk.userPaused, false);
  platform.command(sim, '/kill tenant', { simTime: 440 });
  assert.equal(sim.risk.killLocks.tenant, true);
  assert.equal(sim.getSnapshot().bot.state, 'KILLED');
  const lockedPause = platform.command(sim, '/pause', { simTime: 441 });
  assert.match(lockedPause.reply, /killed/);
  platform.command(sim, '/rearm all', { simTime: 450 });
  assert.equal(sim.risk.locked, false);
  const unknown = platform.command(sim, '/frobnicate', { simTime: 460 });
  assert.match(unknown.reply, /Unknown command/);
  throwsStatus(() => platform.command(sim, 'status', { simTime: 470 }), /start with/);
  const badTwap = platform.command(sim, '/twap cancel 999', { simTime: 475 });
  assert.match(badTwap.reply, /Command failed/);
  const cmdEntry = audit.list({ limit: 50, type: 'telegram' })[0];
  assert.equal(cmdEntry.action, 'telegram.command');
  assert.ok(cmdEntry.detail.command.length > 0);

  // Unlinked Telegram ignores commands.
  platform.updateSettings({ telegramLinked: false }, { simTime: 480 });
  const ignored = platform.command(sim, '/status', { simTime: 481 });
  assert.match(ignored.reply, /not linked/);
  platform.updateSettings({ telegramLinked: true }, { simTime: 490 });

  // Digest.
  const digest = platform.digest(sim, { actor: 'system', simTime: 500 });
  assert.equal(digest.kind, 'digest');
  assert.match(digest.text, /Daily digest/);
  assert.match(digest.text, /KPI /);
  assert.ok(audit.list({ limit: 20 }).some((e) => e.action === 'digest.send'));
  // Outbox is bounded.
  for (let i = 0; i < 260; i++) platform._pushAlert('test', 'info', `bulk ${i}`, 600 + i);
  assert.equal(platform.alerts.length, 200);
  assert.equal(platform.snapshot().alerts.length, 40);
});

// ------------------------------------------------------------------ Billing + affiliate

test('platform: mock billing plans, invoices, payment status and 20% recurring affiliate commission', () => {
  const audit = new AuditLog();
  const platform = new Platform({ audit });
  assert.deepEqual(PLANS.map((p) => p.id), ['self-serve', 'managed-starter', 'managed-growth']);
  assert.equal(platform.billing.planId, 'managed-starter');
  assert.equal(platform.billing.invoices.length, 1);
  const first = platform.billing.invoices[0];
  assert.equal(first.id, 'INV-1001');
  assert.equal(first.amount, 2500);
  assert.equal(first.status, 'unpaid');

  // Paying before any attribution earns no commission.
  const paid0 = platform.billingPay('INV-1001', { simTime: 100 });
  assert.equal(paid0.status, 'paid');
  assert.equal(paid0.commission, 0);
  assert.equal(platform.affiliate.totalCommission, 0);
  throwsStatus(() => platform.billingPay('INV-1001'), /already paid/);
  throwsStatus(() => platform.billingPay('INV-9999'), /Unknown invoice/);
  throwsStatus(() => platform.billingPay(), /No unpaid invoices/);

  // Switch plan issues a new unpaid invoice.
  throwsStatus(() => platform.billingSetPlan('enterprise'), /Unknown plan/);
  assert.equal(platform.billingSetPlan('managed-starter').changed, false);
  const switched = platform.billingSetPlan('managed-growth', { simTime: 200 });
  assert.equal(switched.changed, true);
  assert.equal(switched.invoice.id, 'INV-1002');
  assert.equal(switched.invoice.amount, 5000);
  assert.equal(switched.invoice.status, 'unpaid');
  assert.ok(audit.list({ limit: 20 }).some((e) => e.action === 'billing.plan'));

  // Affiliate attribution: cannot refer yourself, invalid codes rejected.
  throwsStatus(() => platform.affiliateSet('x'), /3.24 characters/);
  throwsStatus(() => platform.affiliateSet('bad code!'), /3.24 characters/);
  const self = platform.affiliateSet(platform.affiliate.code, { simTime: 210 });
  assert.equal(self.attributed, false);
  assert.equal(self.referredBy, null);
  const att = platform.affiliateSet('partner-x', { simTime: 220 });
  assert.equal(att.attributed, true);
  assert.equal(att.referredBy, 'PARTNER-X');
  assert.equal(att.ratePct, 20);
  assert.ok(audit.list({ limit: 20 }).some((e) => e.action === 'affiliate.attribution' && e.after.referredBy === 'PARTNER-X'));

  // Paying invoice INV-1002 credits 20% recurring commission.
  const paid = platform.billingPay('INV-1002', { simTime: 300 });
  assert.equal(paid.status, 'paid');
  assert.equal(paid.affiliateCode, 'PARTNER-X');
  assert.equal(paid.commission, 1000);
  assert.equal(platform.affiliate.totalCommission, 1000);
  assert.equal(platform.affiliate.commissions.length, 1);
  assert.equal(platform.affiliate.commissions[0].invoiceId, 'INV-1002');
  assert.equal(platform.affiliate.commissions[0].ratePct, 20);

  // Second recurring payment on the next invoice earns again (20% recurring, not one-off).
  const selfServe = platform.billingSetPlan('self-serve', { simTime: 400 });
  assert.equal(selfServe.invoice.amount, 299);
  const paid2 = platform.billingPay(undefined, { simTime: 410 }); // defaults to latest unpaid
  assert.equal(paid2.id, selfServe.invoice.id);
  assert.equal(paid2.commission, 59.8);
  assert.equal(platform.affiliate.totalCommission, 1059.8);
  assert.equal(platform.affiliate.commissions.length, 2);

  // Clearing attribution stops future commissions.
  const cleared = platform.affiliateSet('', { simTime: 420 });
  assert.equal(cleared.attributed, false);
  assert.equal(cleared.totalCommission, 1059.8, 'earned commissions are kept');
  const next = platform.billingSetPlan('managed-starter', { simTime: 500 });
  const paid3 = platform.billingPay(next.invoice.id, { simTime: 510 });
  assert.equal(paid3.commission, 0);
  assert.equal(platform.affiliate.totalCommission, 1059.8);

  const snap = platform.snapshot();
  assert.equal(snap.billing.planId, 'managed-starter');
  assert.equal(snap.billing.invoices.length, 4);
  assert.equal(snap.affiliate.ratePct, 20);
  assert.equal(snap.affiliate.commissions.length, 2);
  assert.equal(audit.list({ limit: 100 }).filter((e) => e.action === 'billing.pay').length, 4);
});

// ------------------------------------------------------------------ Band-signature verification (platform side)

test('platform: client-signed band changes verify canonical HMAC, reject tampering and replays', async () => {
  const { signBandPatch, bandMessage, bandPayload } = await import('../src/shared/bandSign.js');
  const platform = new Platform();
  const auth = { tenant: platform.billing.tenant, signingKey: platform.bandSigningKey };
  assert.deepEqual([...BAND_GUARDED_KEYS].sort(), ['bandAction', 'priceBandPct']);

  const patch = { targetSpreadBps: 30, priceBandPct: 20, bandAction: 'one_sided' };
  assert.deepEqual(platform.constructor.bandPayload(patch), { bandAction: 'one_sided', priceBandPct: 20 });
  const sig = await signBandPatch(patch, auth);
  assert.equal(bandMessage(patch, sig.nonce, auth.tenant), platform.constructor.bandMessage(patch, sig.nonce, auth.tenant));
  assert.equal(JSON.stringify(bandPayload(patch)), JSON.stringify(platform.constructor.bandPayload(patch)));

  // Tampered value / action mismatch / malformed / missing signatures are rejected.
  assert.equal(platform.verifyBandSignature({ ...patch, priceBandPct: 21 }, sig).reason, 'signature mismatch');
  assert.equal(platform.verifyBandSignature({ ...patch, bandAction: 'halt' }, sig).reason, 'signature mismatch');
  assert.equal(platform.verifyBandSignature(patch, { nonce: sig.nonce, mac: 'zz' }).reason, 'malformed signature');
  assert.equal(platform.verifyBandSignature(patch, null).reason, 'missing nonce');
  assert.equal(platform.verifyBandSignature(patch, { nonce: '', mac: sig.mac }).reason, 'missing nonce');
  // Non-band keys are outside the signed payload.
  assert.equal(platform.verifyBandSignature({ ...patch, targetSpreadBps: 99 }, sig).ok, true);
  // Replay with the same nonce is rejected.
  assert.equal(platform.verifyBandSignature(patch, sig).reason, 'nonce already used (replay)');
  // signBandPatch returns null when no guarded key is present.
  assert.equal(await signBandPatch({ targetSpreadBps: 30 }, auth), null);
});

// ------------------------------------------------------------------ Reports

test('reports: weekly/monthly CSV and printable HTML from a live snapshot', async () => {
  const app = createApp({ autoStart: false, seed: 5 });
  try {
    for (let i = 0; i < 80; i++) app.tickOnce();
    app.getSim().startTwap({ side: 'sell', totalQty: 40, durationMs: 5000, maxVolumePct: 20, pauseOnDropPct: 3 });
    for (let i = 0; i < 30; i++) app.tickOnce();
    const snap = app.snapshot();
    assert.deepEqual(REPORT_PERIODS, ['weekly', 'monthly']);
    const audit = app.audit.list({ limit: 5000 }).reverse();
    const weekly = buildReport(snap, 'weekly', { audit, tenant: 'demo-tenant', planName: 'Managed Starter' });
    assert.equal(weekly.period, 'weekly');
    assert.match(weekly.periodLabel, /Weekly/);
    assert.equal(weekly.pair, 'TST/USDT');
    assert.equal(weekly.depth.length, 3);
    assert.equal(weekly.twaps.length, 1);
    assert.equal(weekly.twaps[0].side, 'sell');
    assert.equal(weekly.twaps[0].target, '40 TST');
    assert.ok(weekly.pnl.reconciliation.includes('spread capture'));
    assert.ok(weekly.depth.every((d) => d.totalDepth >= d.ownDepth && d.ownSharePct >= 0 && d.ownSharePct <= 100));
    // PnL attribution reconciles.
    const p = weekly.pnl;
    assert.ok(Math.abs((p.spreadCapture + p.fees + p.inventoryMtm) - p.total) < 0.05, `attribution ${p.spreadCapture}+${p.fees}+${p.inventoryMtm} != ${p.total}`);
    // Actions include the TWAP start audit entry.
    assert.ok(weekly.actions.some((a) => a.action === 'twap.start'));

    const csv = reportToCsv(weekly);
    assert.ok(csv.startsWith('section,metric,value,unit_or_note\r\n'));
    assert.match(csv, /report,type,Weekly report/);
    assert.match(csv, /kpi,overall,(green|amber|red)/);
    assert.match(csv, /depth,±1%_total_usdt,/);
    assert.match(csv, /twap,job_1_sell,running,/);
    assert.match(csv, /pnl,total_pnl_usdt,/);
    assert.match(csv, /reference,price,/);
    assert.ok(csv.endsWith('\r\n'));
    assert.ok(!csv.includes('[object Object]'), 'CSV must be flat scalars');

    const html = reportToHtml(weekly);
    assert.match(html, /^<!doctype html>/);
    assert.match(html, /@media print/);
    assert.match(html, /Weekly report — TST\/USDT/);
    assert.match(html, /Depth ±1% \/ ±2% \/ ±5% of mid/);
    assert.match(html, /TWAP/);
    assert.match(html, /No external assets|Local simulation only/);
    assert.ok(!html.includes('<script'), 'printable reports carry no scripts');

    const monthly = buildReport(snap, 'monthly', { audit: [], tenant: 'demo-tenant', planName: 'Managed Growth' });
    assert.equal(monthly.period, 'monthly');
    assert.match(reportToHtml(monthly), /Monthly review — TST\/USDT/);
    assert.match(reportToCsv(monthly), /report,type,Monthly review/);
    // Empty audit is handled gracefully.
    assert.equal(monthly.actions.length, 0);
    // Unknown period falls back to weekly (HTTP layer rejects it with 400/404 instead).
    assert.equal(buildReport(snap, 'yearly').period, 'weekly');
  } finally {
    app.stop();
  }
});

// ------------------------------------------------------------------ Templates

test('templates: vetted setup wizard templates use only editable keys and TWAP tickets stay prefill-only', () => {
  assert.equal(TEMPLATES.length, 6);
  const ids = TEMPLATES.map((t) => t.id);
  for (const id of ['balanced', 'depth_boost', 'reference_sync', 'defensive', 'treasury_twap', 'buyback_twap']) {
    assert.ok(ids.includes(id), `missing template ${id}`);
    const tpl = getTemplate(id);
    assert.ok(tpl.name && tpl.description && tpl.changes);
  }
  assert.equal(getTemplate('nope'), null);
  const sell = getTemplate('treasury_twap');
  assert.equal(sell.twap.side, 'sell');
  assert.equal(sell.twap.totalQty, 500);
  const buy = getTemplate('buyback_twap');
  assert.equal(buy.twap.side, 'buy');
  assert.equal(buy.twap.totalQuote, 500);
  assert.equal(buy.twap.limitPrice, '');
  const defensive = getTemplate('defensive');
  assert.equal(defensive.changes.bandAction, 'one_sided');
  assert.equal(defensive.changes.priceBandPct, 18);
  assert.equal(defensive.changes.killSwitch, undefined);
  assert.ok(!JSON.stringify(TEMPLATES).toLowerCase().includes('volume module'));
});
