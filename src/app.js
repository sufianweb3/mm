import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Simulation } from './engine/simulation.js';
import { DEFAULT_CONFIG, EDITABLE_CONFIG, PAIR, TICK_MS, sanitizeConfigPatch } from './engine/config.js';
import { AuditLog } from './engine/audit.js';
import { KILL_SCOPES } from './engine/risk.js';
import { TWAP_DEFAULTS } from './engine/twap.js';
import { SCENARIOS } from './shared/scenarios.js';
import { TEMPLATES, getTemplate } from './shared/templates.js';
import { Platform, BAND_GUARDED_KEYS } from './platform/platform.js';
import { buildReport, reportToCsv, reportToHtml, REPORT_PERIODS } from './platform/reports.js';
import { TestnetService } from './testnet/service.js';
import { TESTNET_STRESS_REPORT } from './shared/testnetReport.js';

// Not named __filename/__dirname: the Netlify Server bundle wrapper declares those identifiers.
const moduleFile = fileURLToPath(import.meta.url);
const moduleDir = path.dirname(moduleFile);
const WEB_ROOT = path.resolve(moduleDir, 'web');
const SHARED_ROOT = path.resolve(moduleDir, 'shared');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const MAX_BODY_BYTES = 64 * 1024;
const VALID_SPEEDS = [1, 2, 4, 8];
const WATCHDOG_TIMEOUT_MS = 1500;
const WATCHDOG_CHECK_MS = 250;

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end(payload);
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(httpError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(httpError(400, 'JSON body must be an object'));
        }
        resolve(parsed);
      } catch {
        reject(httpError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }
  let rel;
  let root;
  if (pathname === '/') {
    rel = 'index.html';
    root = WEB_ROOT;
  } else if (pathname.startsWith('/shared/')) {
    rel = pathname.slice('/shared/'.length);
    root = SHARED_ROOT;
  } else {
    rel = pathname.slice(1);
    root = WEB_ROOT;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Bad path' });
  }
  if (!path.extname(decoded)) decoded += '.html'; // clean URLs fallback
  const filePath = path.resolve(root, decoded);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (filePath !== root && !filePath.startsWith(rootWithSep)) {
    return sendJson(res, 403, { ok: false, error: 'Forbidden' });
  }
  try {
    const data = await fs.readFile(filePath);
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS,
    });
    if (req.method === 'HEAD') res.end();
    else res.end(data);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') {
      return sendJson(res, 404, { ok: false, error: 'Not found' });
    }
    throw err;
  }
}

function createSim({ seed, config, audit = null, onEvent = null } = {}) {
  const sim = new Simulation({ seed, config, audit, onEvent });
  sim.step();
  return sim;
}

/**
 * Create the HTTP application. No exchange, database, auth provider or third-party service.
 * Options: { sim?, autoStart?, tickMs?, broadcastMs?, seed?, platform? }
 */
export function createApp({
  sim: injectedSim = null, autoStart = true, tickMs = TICK_MS, broadcastMs = 200, seed,
  platform: injectedPlatform = null, testnet: injectedTestnet = null,
} = {}) {
  const platform = injectedPlatform || new Platform({ audit: injectedSim?.auditLog || new AuditLog() });
  const audit = platform.audit;
  const testnet = injectedTestnet || new TestnetService({ audit });
  const onEngineEvent = (evt) => platform.handleEngineEvent(evt);

  function buildSim({ seed: s, config } = {}) {
    return createSim({ seed: s, config, audit, onEvent: onEngineEvent });
  }

  let sim = injectedSim || buildSim({ seed });
  if (injectedSim) {
    // Keep platform state (alerts, keys, audit) shared with an injected simulation.
    injectedSim.auditLog = audit;
    injectedSim._providedAudit = audit;
    injectedSim._onEvent = onEngineEvent;
  }

  const runtime = {
    speed: 1,
    running: true,
    clients: new Set(),
    tickTimer: null,
    broadcastTimer: null,
    watchdogTimer: null,
    lastError: null,
    started: false,
    // Dead-man's switch simulation: a local watchdog on the "second host". The engine refreshes
    // the heartbeat on every tick; if heartbeats stop, the watchdog executes cancel-all.
    watchdog: {
      enabled: true,
      timeoutMs: WATCHDOG_TIMEOUT_MS,
      lastBeatWall: Date.now(),
      beats: 0,
      fault: false,
      triggered: false,
      triggeredAt: null,
      triggeredReason: null,
      lastAction: null,
    },
    // Real-testnet price bridge: polls the selected testnet pool and feeds its normalized price
    // into the simulation fair value so the bot reacts to real testnet swaps.
    testnetSync: {
      enabled: false,
      chain: null,
      timer: null,
      busy: false,
      inflight: null,
      inflightChain: null,
      indexPrice: null,
      rawPrice: null,
      priceNativePerToken: null,
      baselinePriceNative: null,
      updatedAt: null,
      lastPollAt: null,
      lastError: null,
      live: null,
      polls: 0,
    },
  };

  function watchdogView() {
    const wd = runtime.watchdog;
    return {
      enabled: wd.enabled,
      timeoutMs: wd.timeoutMs,
      ageMs: Math.max(0, Date.now() - wd.lastBeatWall),
      beats: wd.beats,
      fault: wd.fault,
      triggered: wd.triggered,
      triggeredAt: wd.triggeredAt,
      triggeredReason: wd.triggeredReason,
      lastAction: wd.lastAction,
      host: 'watchdog-sim (second host, static IP 203.0.113.20)',
      heartbeat: 'ops.heartbeat (engine → watchdog)',
    };
  }

  function testnetSyncView() {
    const s = runtime.testnetSync;
    return {
      enabled: s.enabled, chain: s.chain, indexPrice: s.indexPrice, rawPrice: s.rawPrice,
      priceNativePerToken: s.priceNativePerToken, baselinePriceNative: s.baselinePriceNative,
      updatedAt: s.updatedAt, lastPollAt: s.lastPollAt, lastError: s.lastError,
      polls: s.polls, live: s.live, intervalMs: 2000,
    };
  }

  /**
   * Poll the active testnet pool and push the normalized index into the simulation.
   * In-flight reads are single-flight per chain: concurrent timer ticks share the same promise,
   * and a chain switch never applies an old chain's -- or mismatched baseline -- result to the
   * new chain. Pass `fresh: true` to wait out a poll that started before a swap and read again.
   */
  async function refreshTestnetSync({ fresh = false } = {}) {
    const s = runtime.testnetSync;
    for (;;) {
      if (!s.enabled || !s.chain) return false;
      if (s.inflight) {
        if (!fresh && s.inflightChain === s.chain) return s.inflight;
        try { await s.inflight; } catch { /* result is handled below */ }
        fresh = false;
        continue;
      }
      const chain = s.chain;
      let p;
      p = (async () => {
        s.busy = true;
        try {
          const live = await testnet.readChainLive(chain, { force: true });
          // Discard a read that finished after the operator switched chains or disabled sync.
          if (!s.enabled || s.chain !== chain) return false;
          const normalized = testnet.normalizedPrice(chain, live);
          s.live = live;
          s.indexPrice = normalized.price;
          s.rawPrice = normalized.rawPrice;
          s.priceNativePerToken = live.priceNativePerToken;
          s.baselinePriceNative = normalized.baselinePriceNative;
          s.updatedAt = new Date().toISOString();
          s.lastPollAt = Date.now();
          s.lastError = null;
          s.polls++;
          const dep = testnet.deployments().chains?.[chain];
          sim.setRealMarket({
            enabled: true, chain, source: `${dep?.name || chain} pool ${dep?.pool?.address || dep?.pool?.vault || ''}`.trim(),
            price: normalized.price, rawPrice: normalized.rawPrice, priceNativePerToken: live.priceNativePerToken,
            baselinePriceNative: normalized.baselinePriceNative, reserveToken: live.reserveTokenUi,
            reserveNative: live.reserveNativeUi, swaps: live.swaps, updatedAt: s.updatedAt,
          });
          return true;
        } catch (err) {
          if (s.chain === chain) {
            s.lastError = err.message || String(err);
            s.lastPollAt = Date.now();
          }
          return false;
        } finally {
          if (s.inflight === p) {
            s.inflight = null;
            s.inflightChain = null;
            s.busy = false;
          }
        }
      })();
      s.inflight = p;
      s.inflightChain = chain;
      return await p;
    }
  }

  function stopTestnetTimer() {
    const s = runtime.testnetSync;
    if (s.timer) clearInterval(s.timer);
    s.timer = null;
  }

  async function setTestnetSync({ enabled, chain } = {}) {
    const s = runtime.testnetSync;
    if (enabled) {
      const nextChain = chain ? String(chain) : s.chain;
      if (!nextChain) throw httpError(400, 'chain is required to enable testnet sync');
      const dep = testnet.descriptor(nextChain);
      if (!dep) throw httpError(400, `No deployment found for chain: ${nextChain}`);
      if (!(Number(dep.initialPriceNative) > 0)) throw httpError(400, `No baseline pool price for ${nextChain}`);
      const chainChanged = s.chain !== nextChain;
      if (!s.enabled || chainChanged) {
        s.enabled = true;
        s.lastError = null;
      }
      s.chain = nextChain;
      if (!s.timer || chainChanged) {
        stopTestnetTimer();
        s.timer = setInterval(() => { refreshTestnetSync().then((ok) => { if (ok) broadcast(); }); }, 2000);
        if (typeof s.timer.unref === 'function') s.timer.unref();
      }
      await refreshTestnetSync({ fresh: true });
      if (s.lastError) throw httpError(502, `Could not read ${nextChain} pool: ${s.lastError}`);
      audit.add({
        t: sim.t, simTime: sim.t, actor: 'operator', action: 'testnet.sync.enable', target: nextChain,
        after: { indexPrice: s.indexPrice, rawPrice: s.rawPrice, baselinePriceNative: s.baselinePriceNative },
        detail: `Bot fair value now follows real ${dep.name} pool price`,
      });
      return testnetSyncView();
    }
    const was = s.enabled;
    s.enabled = false;
    stopTestnetTimer();
    sim.setRealMarket(null);
    s.indexPrice = null; s.rawPrice = null; s.priceNativePerToken = null; s.baselinePriceNative = null;
    s.updatedAt = null; s.lastError = null; s.live = null;
    if (was) {
      audit.add({
        t: sim.t, simTime: sim.t, actor: 'operator', action: 'testnet.sync.disable', target: s.chain || '',
        detail: 'Real testnet feed disabled; simulated market resumed',
      });
    }
    return testnetSyncView();
  }

  function snapshot() {
    const base = sim.getSnapshot({
      speed: runtime.speed, running: runtime.running, watchdog: watchdogView(),
    });
    return { ...base, platform: platform.snapshot(), testnetSync: testnetSyncView() };
  }

  function broadcast() {
    if (runtime.clients.size === 0) return;
    let payload;
    try {
      payload = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
    } catch (err) {
      console.error('[broadcast] failed to build snapshot:', err);
      return;
    }
    for (const res of runtime.clients) {
      try {
        if (!res.writableEnded) res.write(payload);
      } catch {
        runtime.clients.delete(res);
      }
    }
  }

  function beatWatchdog() {
    const wd = runtime.watchdog;
    if (wd.fault) return;
    wd.lastBeatWall = Date.now();
    wd.beats++;
  }

  /** Evaluate the dead-man's switch. Exposed for deterministic tests. */
  function checkWatchdog(now = Date.now()) {
    const wd = runtime.watchdog;
    if (!wd.enabled) return false;
    if (wd.triggered) return false;
    const age = now - wd.lastBeatWall;
    if (!wd.fault && age <= wd.timeoutMs) return false;
    wd.triggered = true;
    wd.triggeredAt = new Date(now).toISOString();
    wd.triggeredReason = wd.fault
      ? 'Dead-man switch drill: engine heartbeats withheld'
      : `Dead-man switch: heartbeat missed by ${Math.max(0, Math.round(age))}ms (timeout ${wd.timeoutMs}ms)`;
    const cancelled = sim.watchdogCancelAll(wd.triggeredReason, { actor: 'watchdog-sim' });
    wd.lastAction = { at: wd.triggeredAt, cancelled, reason: wd.triggeredReason };
    return true;
  }

  function restoreWatchdog() {
    const wd = runtime.watchdog;
    wd.fault = false;
    wd.triggered = false;
    wd.triggeredAt = null;
    wd.triggeredReason = null;
    wd.lastBeatWall = Date.now();
  }

  function tickOnce() {
    if (!runtime.running) return;
    // Dead-man switch drill: the "engine" is frozen and withholds heartbeats, so it cannot
    // re-quote after the watchdog's cancel-all. Restoring the heartbeat resumes stepping.
    if (runtime.watchdog.fault) return;
    try {
      for (let i = 0; i < runtime.speed; i++) sim.step();
      runtime.lastError = null;
      beatWatchdog();
    } catch (err) {
      console.error('[engine] tick failed, pausing simulation:', err);
      runtime.running = false;
      runtime.lastError = err.message;
    }
  }

  function start() {
    if (runtime.started) return;
    runtime.started = true;
    runtime.watchdog.lastBeatWall = Date.now();
    runtime.tickTimer = setInterval(tickOnce, tickMs);
    runtime.broadcastTimer = setInterval(broadcast, broadcastMs);
    runtime.watchdogTimer = setInterval(() => {
      if (checkWatchdog()) broadcast();
    }, WATCHDOG_CHECK_MS);
  }

  function stop() {
    runtime.started = false;
    if (runtime.tickTimer) clearInterval(runtime.tickTimer);
    if (runtime.broadcastTimer) clearInterval(runtime.broadcastTimer);
    if (runtime.watchdogTimer) clearInterval(runtime.watchdogTimer);
    stopTestnetTimer();
    runtime.tickTimer = null;
    runtime.broadcastTimer = null;
    runtime.watchdogTimer = null;
    for (const res of runtime.clients) {
      try { res.end(); } catch { /* already closed */ }
    }
    runtime.clients.clear();
  }

  function handleSse(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...SECURITY_HEADERS,
    });
    res.write('retry: 1000\n\n');
    runtime.clients.add(res);
    try {
      res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
    } catch { /* client went away */ }
    const cleanup = () => runtime.clients.delete(res);
    req.on('close', cleanup);
    res.on('error', cleanup);
  }

  // ------------------------------------------------------------------ Client-signed band changes

  /** Enforce the simulated client signature when a config patch touches price-band keys. */
  function requireBandSignature(patch, body, { context = 'configure' } = {}) {
    const guardedPresent = BAND_GUARDED_KEYS.filter((key) => patch && key in patch);
    if (guardedPresent.length === 0) return;
    const signature = body.bandSignature && typeof body.bandSignature === 'object' ? body.bandSignature : null;
    const check = signature
      ? platform.verifyBandSignature(patch, signature)
      : { ok: false, reason: 'signature missing — price-band changes require a client signature', nonce: null };
    if (!check.ok) {
      audit.add({
        t: sim.t, simTime: sim.t, actor: 'api', action: 'config.band.rejected', target: context,
        after: { keys: guardedPresent, accepted: false }, detail: `Client signature rejected: ${check.reason}`,
      });
      throw httpError(403, `Price-band change rejected: ${check.reason}. Sign the guarded keys (${BAND_GUARDED_KEYS.join(', ')}) with the simulated client key.`);
    }
    audit.add({
      t: sim.t, simTime: sim.t, actor: 'client', action: 'config.band.signed', target: context,
      after: { keys: guardedPresent, values: Platform.bandPayload(patch), nonce: check.nonce },
      detail: 'Verified simulated client HMAC-SHA256 signature over price-band change',
    });
  }

  // ------------------------------------------------------------------ Reports

  function buildReportFor(period) {
    const p = String(period || 'weekly').toLowerCase();
    if (!REPORT_PERIODS.includes(p)) throw httpError(400, `Unknown report period: ${period}`);
    const auditExcerpt = [...audit.entries].slice(-500).reverse().map((e) => ({ ...e }));
    return buildReport(snapshot(), p, {
      audit: auditExcerpt,
      tenant: platform.billing.tenant,
      planName: platform._currentPlan().name,
    });
  }

  async function handleControl(req, res) {
    const body = await readJsonBody(req);
    const action = body.action;
    const result = { ok: true, action };
    const actor = typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim().slice(0, 40) : 'operator';
    const twapCall = (fn) => {
      try {
        return fn();
      } catch (err) {
        if (err.statusCode) throw err;
        throw httpError(400, err.message);
      }
    };

    switch (action) {
      case 'scenario': {
        if (typeof body.name !== 'string') throw httpError(400, 'Scenario name is required');
        if (!SCENARIOS.some((s) => s.id === body.name)) throw httpError(400, `Unknown scenario: ${body.name}`);
        try {
          sim.startScenario(body.name, { intensity: body.intensity });
        } catch (err) {
          if (err.statusCode) throw err;
          throw httpError(400, err.message);
        }
        break;
      }
      case 'cancel-scenario': {
        sim.cancelScenario();
        break;
      }
      case 'speed': {
        const speed = Number(body.speed);
        if (!VALID_SPEEDS.includes(speed)) throw httpError(400, `Speed must be one of ${VALID_SPEEDS.join(', ')}`);
        runtime.speed = speed;
        break;
      }
      case 'pause-sim': {
        runtime.running = !body.paused;
        if (runtime.running) beatWatchdog();
        break;
      }
      case 'auto-stress': {
        sim.setAutoStress(!!body.enabled);
        break;
      }
      case 'bot-pause': {
        sim.setBotPaused(!!body.paused);
        break;
      }
      case 'bot-kill': {
        sim.killBot();
        break;
      }
      case 'bot-rearm': {
        sim.rearmBot();
        break;
      }
      case 'kill-switch': {
        const scope = body.scope === undefined ? 'bot' : String(body.scope);
        if (!KILL_SCOPES.includes(scope)) throw httpError(400, `Kill scope must be one of ${KILL_SCOPES.join(', ')}`);
        result.scope = sim.killSwitch(scope, { actor });
        break;
      }
      case 'rearm-switch': {
        const scope = body.scope === undefined ? 'all' : String(body.scope);
        if (!(scope === 'all' || KILL_SCOPES.includes(scope))) {
          throw httpError(400, `Rearm scope must be "all" or one of ${KILL_SCOPES.join(', ')}`);
        }
        sim.rearmSwitch(scope, { actor });
        break;
      }
      case 'feed-fault': {
        const patch = body.fault && typeof body.fault === 'object' ? body.fault : body;
        result.changed = sim.setFeedFault(patch, { actor });
        break;
      }
      case 'twap-start': {
        const input = body.twap && typeof body.twap === 'object' ? body.twap : body;
        result.job = twapCall(() => sim.startTwap(input, { actor }));
        break;
      }
      case 'twap-cancel': {
        if (body.id === undefined || body.id === null) throw httpError(400, 'TWAP job id is required');
        result.job = twapCall(() => sim.cancelTwap(body.id, { actor }));
        break;
      }
      case 'apply-template': {
        const tpl = getTemplate(body.id);
        if (!tpl) throw httpError(400, `Unknown template: ${String(body.id)}`);
        requireBandSignature(tpl.changes, body, { context: `template:${tpl.id}` });
        result.template = { id: tpl.id, name: tpl.name };
        result.changed = sim.updateConfig(tpl.changes, { actor });
        result.twapTicket = tpl.twap ? { ...tpl.twap } : null;
        audit.add({
          t: sim.t, simTime: sim.t, actor, action: 'template.apply', target: tpl.id,
          after: { changed: result.changed, twapPrefill: !!tpl.twap },
        });
        break;
      }
      case 'configure': {
        const patch = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
        requireBandSignature(patch, body, { context: 'configure' });
        result.changed = sim.updateConfig(patch, { actor });
        break;
      }
      case 'reset': {
        const seed = body.seed === undefined ? undefined : Number(body.seed);
        if (seed !== undefined && (!Number.isFinite(seed) || seed < 0)) throw httpError(400, 'Seed must be a non-negative number');
        if (body.config !== undefined) {
          const patch = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
          requireBandSignature(patch, body, { context: 'reset' });
        }
        sim = buildSim({ seed, config: body.config });
        runtime.speed = 1;
        runtime.running = true;
        runtime.lastError = null;
        restoreWatchdog();
        if (runtime.testnetSync.enabled && runtime.testnetSync.indexPrice) {
          // Keep the real testnet feed attached across a simulation reset.
          const ts = runtime.testnetSync;
          const dep = testnet.deployments().chains?.[ts.chain];
          sim.setRealMarket({
            enabled: true, chain: ts.chain, source: `${dep?.name || ts.chain} pool ${dep?.pool?.address || dep?.pool?.vault || ''}`.trim(),
            price: ts.indexPrice, rawPrice: ts.rawPrice, priceNativePerToken: ts.priceNativePerToken,
            baselinePriceNative: ts.baselinePriceNative,
            reserveToken: ts.live?.reserveTokenUi, reserveNative: ts.live?.reserveNativeUi,
            swaps: ts.live?.swaps, updatedAt: ts.updatedAt,
          });
        }
        result.seed = sim.seed;
        break;
      }
      case 'watchdog-fault': {
        const wd = runtime.watchdog;
        if (body.enabled) {
          wd.fault = true;
          wd.triggered = false;
          if (body.immediate) {
            wd.lastBeatWall = Date.now() - wd.timeoutMs - 1;
            result.triggered = checkWatchdog();
          }
        } else {
          restoreWatchdog();
        }
        break;
      }
      case 'key-add': {
        const payload = body.key && typeof body.key === 'object' ? body.key : body;
        result.key = platform.addKey(payload, { simTime: sim.t, actor });
        break;
      }
      case 'key-test': {
        result.key = platform.testKey(body.id, { requestIp: body.requestIp, signedRequest: body.signedRequest !== false }, { simTime: sim.t, actor });
        break;
      }
      case 'key-rotate': {
        result.key = platform.rotateKey(body.id, { simTime: sim.t, actor });
        break;
      }
      case 'key-revoke': {
        result.key = platform.revokeKey(body.id, { simTime: sim.t, actor });
        break;
      }
      case 'alert-settings': {
        const patch = body.settings && typeof body.settings === 'object' ? body.settings : body;
        result.changed = platform.updateSettings(patch, { simTime: sim.t, actor }).changed;
        break;
      }
      case 'alert-command': {
        const out = platform.command(sim, body.command, { actor: 'telegram-sim', simTime: sim.t });
        result.reply = out.reply;
        break;
      }
      case 'alert-digest': {
        result.alert = platform.digest(sim, { actor, simTime: sim.t });
        break;
      }
      case 'alert-read': {
        result.marked = platform.markAlertsRead({ simTime: sim.t, actor });
        break;
      }
      case 'billing-set-plan': {
        const out = platform.billingSetPlan(String(body.planId || ''), { simTime: sim.t, actor });
        result.changed = out.changed;
        result.invoice = out.invoice || null;
        break;
      }
      case 'billing-pay': {
        result.invoice = platform.billingPay(body.invoiceId, { simTime: sim.t, actor });
        break;
      }
      case 'affiliate-set': {
        result.affiliate = platform.affiliateSet(body.code, { simTime: sim.t, actor });
        break;
      }
      case 'testnet-swap': {
        try {
          result.swap = await testnet.swap({
            chain: body.chain, direction: body.direction, amount: body.amount, actor,
          });
        } catch (err) {
          if (err.statusCode) throw err;
          throw httpError(400, err.message || String(err));
        }
        // If the bot is following this chain, pull the new pool price immediately. Force a new
        // read even when a periodic poll started before the swap finished.
        if (runtime.testnetSync.enabled && runtime.testnetSync.chain === body.chain) {
          await refreshTestnetSync({ fresh: true });
        }
        break;
      }
      case 'testnet-sync': {
        try {
          result.testnetSync = await setTestnetSync({
            enabled: body.enabled !== false, chain: body.chain,
          });
        } catch (err) {
          if (err.statusCode) throw err;
          throw httpError(400, err.message || String(err));
        }
        break;
      }
      default:
        throw httpError(400, `Unknown action: ${String(action)}`);
    }

    broadcast();
    sendJson(res, 200, { ...result, state: snapshot() });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === '/api/health') {
        const wd = watchdogView();
        return sendJson(res, 200, {
          ok: true, running: runtime.running, speed: runtime.speed,
          simTimeMs: sim.t, clients: runtime.clients.size, lastError: runtime.lastError,
          watchdog: { triggered: wd.triggered, fault: wd.fault, ageMs: wd.ageMs, beats: wd.beats },
        });
      }
      if (req.method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, snapshot());
      }
      if (req.method === 'GET' && pathname === '/api/meta') {
        return sendJson(res, 200, {
          pair: PAIR, scenarios: SCENARIOS, editableConfig: EDITABLE_CONFIG,
          defaults: DEFAULT_CONFIG, speeds: VALID_SPEEDS,
          templates: TEMPLATES,
          twapDefaults: TWAP_DEFAULTS,
          killScopes: KILL_SCOPES,
          bandAuth: {
            tenant: platform.billing.tenant,
            algorithm: 'HMAC-SHA256',
            signingKey: platform.bandSigningKey,
            guardedKeys: BAND_GUARDED_KEYS,
            nonceFormat: 'any unique string (max 80 chars); single use',
            messageFormat: 'band-change:v1:<tenant>:<nonce>:<JSON of guarded keys present in patch, sorted>',
            note: 'Simulated client-held key for the local lab only.',
          },
        });
      }
      if (req.method === 'GET' && pathname === '/api/testnet') {
        const state = await testnet.getState();
        return sendJson(res, 200, { ...state, sync: testnetSyncView() });
      }
      if (req.method === 'GET' && pathname === '/api/testnet/report') {
        return sendJson(res, 200, { ok: true, report: TESTNET_STRESS_REPORT });
      }
      if (req.method === 'GET' && pathname === '/api/testnet/report.md') {
        const md = TESTNET_STRESS_REPORT.markdown;
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Length': Buffer.byteLength(md),
          'Content-Disposition': 'inline; filename="ladderlab-testnet-stress-report.md"',
          'Cache-Control': 'no-store',
          ...SECURITY_HEADERS,
        });
        return res.end(md);
      }
      if (req.method === 'GET' && pathname === '/api/audit') {
        const limitRaw = Number(url.searchParams.get('limit') || 100);
        const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.floor(limitRaw))) : 100;
        const typeFilter = (url.searchParams.get('type') || url.searchParams.get('action') || '').trim().slice(0, 40);
        const entries = audit.list({ limit, type: typeFilter || null });
        return sendJson(res, 200, {
          ok: true, total: audit.size, entries, filter: typeFilter || null,
          actor: 'append-only audit log (in-memory, survives simulation resets)',
        });
      }
      const reportMatch = pathname.match(/^\/api\/reports\/(weekly|monthly)\.(csv|html)$/);
      if (req.method === 'GET' && reportMatch) {
        const [, period, format] = reportMatch;
        const report = buildReportFor(period);
        if (format === 'csv') {
          const csv = reportToCsv(report);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Length': Buffer.byteLength(csv),
            'Content-Disposition': `attachment; filename="ladderlab-${period}-${report.generatedAt.slice(0, 10)}.csv"`,
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS,
          });
          return res.end(csv);
        }
        const html = reportToHtml(report);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Content-Disposition': `inline; filename="ladderlab-${period}-${report.generatedAt.slice(0, 10)}.html"`,
          'Cache-Control': 'no-store',
          ...SECURITY_HEADERS,
        });
        return res.end(html);
      }
      if (req.method === 'GET' && pathname === '/api/stream') {
        return handleSse(req, res);
      }
      if (req.method === 'POST' && pathname === '/api/control') {
        return await handleControl(req, res);
      }
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { ok: false, error: 'API route not found' });
      }
      return await serveStatic(req, res, pathname);
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) console.error('[http] error:', err);
      if (!res.headersSent) sendJson(res, status, { ok: false, error: status >= 500 ? 'Internal server error' : err.message });
      else res.end();
    }
  });

  if (autoStart) start();

  return {
    server,
    runtime,
    platform,
    audit,
    start,
    stop,
    broadcast,
    tickOnce,
    checkWatchdog,
    snapshot,
    getSim: () => sim,
    setSim: (next) => { sim = next; },
  };
}

export { createSim };
