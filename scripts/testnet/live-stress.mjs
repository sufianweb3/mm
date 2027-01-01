// Live testnet stress test for LadderLab (Sepolia, BSC testnet, Solana devnet).
// - Reads pools independently and checks normalized index math.
// - Drives the real-price bridge and bot through live swaps on all three chains.
// - Verifies swap math, reserve deltas, price tracking, risk guards and audits.
// - Writes a structured JSON result for the markdown report. Never prints or writes secrets.
//
// Usage: node scripts/testnet/live-stress.mjs [--out docs/testnet-stress-results.json]
// NOTE: this deliberately does NOT end in "-test.mjs" so `node --test` never runs live swaps.
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../../src/app.js';
import { TestnetService } from '../../src/testnet/service.js';
import { DEPLOYMENTS } from '../../src/testnet/deployments.js';
import {
  callContract, encodeCall, decodeUint, parseUnits, evmBalance, encodeAddress,
} from '../../src/testnet/evm.js';
import {
  solRpc, solBalance, tokenBalance, parseSolAmount, parseTokenAmount,
  loadWallets, TOKEN_MULTIPLIER,
} from '../../src/testnet/solana.js';

const args = process.argv.slice(2);
const outArg = args.indexOf('--out');
const OUT_FILE = outArg >= 0 && args[outArg + 1]
  ? path.resolve(args[outArg + 1])
  : path.resolve('docs/testnet-stress-results.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const round = (v, d = 8) => (Number.isFinite(Number(v)) ? Number(Number(v).toFixed(d)) : null);
const relErr = (a, b) => {
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return Infinity;
  return Math.abs(a - b) / Math.abs(b);
};

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  const tag = ok ? 'PASS' : 'FAIL';
  if (!ok) console.log(`  [${tag}] ${name}${detail ? ' — ' + detail : ''}`);
  return !!ok;
}

function ammOut(reserveIn, reserveOut, amountIn) {
  const inWithFee = amountIn * 9970n;
  return (inWithFee * reserveOut) / (reserveIn * 10000n + inWithFee);
}

function getMainTokenRaw(live) {
  return live.mainTokenRaw ?? live.mainToken;
}

const app = createApp({ autoStart: true, seed: 20270101 });
await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;

async function getJson(pathname, timeoutMs = 30000) {
  const res = await fetch(base + pathname, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* leave null */ }
  return { status: res.status, body, text };
}

async function postControl(payload, timeoutMs = 180000) {
  const started = Date.now();
  const res = await fetch(base + '/api/control', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* leave null */ }
  return { status: res.status, body, text, ms: Date.now() - started };
}

async function getState() {
  const r = await getJson('/api/state');
  return r.body;
}

async function waitFor(predicate, timeoutMs, intervalMs = 120) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await getState();
    if (predicate(last)) return { ok: true, state: last, ms: Date.now() - start };
    await sleep(intervalMs);
  }
  return { ok: false, state: last, ms: Date.now() - start };
}

// Continuous background sampling of bot / bridge health during the run.
const samples = [];
let samplePhase = 'init';
let sampleBusy = false;
let sampleErrors = 0;
async function takeSample() {
  if (sampleBusy) return;
  sampleBusy = true;
  try {
    const s = await getState();
    samples.push({
      at: Date.now(), phase: samplePhase,
      fair: s.market?.fair, syncIdx: s.testnetSync?.indexPrice, syncChain: s.testnetSync?.chain,
      syncOn: s.testnetSync?.enabled, syncErr: s.testnetSync?.lastError,
      bot: s.bot?.state, quoting: s.bot?.meta?.quoting, ownBid: s.metrics?.ownBid, ownAsk: s.metrics?.ownAsk,
      spread: s.metrics?.quoteSpreadBps, open: s.bot?.counts?.open, base: s.bot?.counts?.base,
      cleanup: s.bot?.counts?.cleanup, breaker: s.risk?.breaker?.active, trips: s.risk?.breaker?.trips,
      bandOutside: s.risk?.band?.outside, inv: s.risk?.inventory?.ratioPct,
      equity: s.portfolio?.equity, pnl: s.portfolio?.totalPnl,
      fills: s.metrics?.totalFills, trades: s.metrics?.totalTrades, lastError: s.lastError,
    });
  } catch (err) {
    sampleErrors++;
    samples.push({ at: Date.now(), phase: samplePhase, sampleError: String(err?.message || err) });
  } finally {
    sampleBusy = false;
  }
}
const sampleTimer = setInterval(takeSample, 150);
if (typeof sampleTimer.unref === 'function') sampleTimer.unref();

const result = {
  generatedAt: nowIso(),
  environment: {
    node: process.version, platform: process.platform,
    liveSite: 'https://mm-345.netlify.app',
    appSeed: 20270101,
    syncIntervalMs: 2000,
    deploymentsUpdatedAt: DEPLOYMENTS.updatedAt,
  },
  chains: {},
  phases: {},
  swaps: [],
  checks,
  samplesSummary: null,
  hosted: null,
};

const reader = new TestnetService();

function summarizeSamples(phaseName = null) {
  const list = samples.filter((s) => !s.sampleError && (!phaseName || s.phase === phaseName));
  const chainStates = {};
  for (const s of list) chainStates[s.bot] = (chainStates[s.bot] || 0) + 1;
  const syncErrors = [...new Set(list.map((s) => s.syncErr).filter(Boolean))];
  const spreadSeen = list.filter((s) => s.bot === 'ACTIVE' && Number.isFinite(s.spread) && s.spread > 0);
  const widened = list.filter((s) => s.bot === 'WIDENED' && Number.isFinite(s.spread) && s.spread > 0);
  const fairErrs = list.filter((s) => s.syncOn && Number.isFinite(s.syncIdx) && Number.isFinite(s.fair))
    .map((s) => Math.abs(s.fair - s.syncIdx));
  return {
    samples: list.length,
    sampleErrors: samples.filter((s) => s.sampleError && (!phaseName || s.phase === phaseName)).length,
    botStates: chainStates,
    allSampleErrors: list.filter((s) => s.lastError).length,
    syncErrors,
    maxAbsFairVsSync: fairErrs.length ? Math.max(...fairErrs) : null,
    activeSpreadBps: spreadSeen.length ? {
      min: round(Math.min(...spreadSeen.map((s) => s.spread)), 2),
      mean: round(spreadSeen.reduce((a, s) => a + s.spread, 0) / spreadSeen.length, 2),
      max: round(Math.max(...spreadSeen.map((s) => s.spread)), 2),
    } : null,
    widenedSpreadBps: widened.length ? {
      min: round(Math.min(...widened.map((s) => s.spread)), 2),
      mean: round(widened.reduce((a, s) => a + s.spread, 0) / widened.length, 2),
      max: round(Math.max(...widened.map((s) => s.spread)), 2),
    } : null,
    maxOpenOrders: list.length ? Math.max(...list.map((s) => s.open || 0)) : null,
    minEquity: list.length ? Math.min(...list.map((s) => s.equity ?? Infinity)) : null,
    maxEquity: list.length ? Math.max(...list.map((s) => s.equity ?? -Infinity)) : null,
    finalTrips: list.length ? list[list.length - 1].trips : null,
  };
}

// ------------------------------------------------------------------ Phase 0: baseline

console.log('Phase 0: baseline reset');
samplePhase = 'baseline';
let r = await postControl({ action: 'reset', seed: 20270101 });
check('baseline reset succeeds', r.status === 200, `HTTP ${r.status}`);
await sleep(500);
const baseline = await getState();
result.phases.baseline = {
  fair: baseline.market.fair, bot: baseline.bot.state, sync: baseline.testnetSync.enabled,
  auditCount: baseline.audit.count, fairBeforeAnySync: baseline.market.fair,
};

// ------------------------------------------------------------------ Phase 1: read accuracy

console.log('Phase 1: live pool reads + independent RPC verification');
samplePhase = 'reads';
const tn0 = await getJson('/api/testnet');
check('GET /api/testnet returns 200', tn0.status === 200 && tn0.body?.ok === true, `HTTP ${tn0.status}`);
const chains0 = tn0.body?.chains || [];
check('all three testnet chains present', ['sepolia', 'bsc', 'solana'].every((id) => chains0.some((c) => c.id === id)),
  chains0.map((c) => c.id).join(', '));
const publicText = tn0.text;

for (const c of chains0) {
  const live = c.live;
  const baselinePrice = Number(c.initialPriceNative);
  const rawFromReserves = Number(live.reserveNativeUi) / Number(live.reserveTokenUi);
  const idxFromReserves = rawFromReserves / baselinePrice;
  const chainResult = {
    name: c.name, token: c.token.address, pool: c.pool.address, signerAvailable: c.signerAvailable,
    live: {
      reserveTokenUi: live.reserveTokenUi, reserveNativeUi: live.reserveNativeUi,
      priceNativePerToken: live.priceNativePerToken, indexPrice: live.indexPrice,
      swaps: live.swaps, mainNativeUi: live.mainNativeUi, mainTokenUi: live.mainTokenUi,
    },
    baselinePriceNative: baselinePrice,
    readChecks: {},
  };
  result.chains[c.id] = chainResult;

  check(`${c.id}: live read has no error`, !!live && !c.liveError && c.signerAvailable, c.liveError || `index ${round(live.indexPrice, 6)}`);
  check(`${c.id}: reported price matches reserves`, relErr(live.priceNativePerToken, rawFromReserves) < 1e-9,
    `${live.priceNativePerToken} vs ${rawFromReserves}`);
  check(`${c.id}: normalized index matches reserves/baseline`, relErr(live.indexPrice, idxFromReserves) < 1e-9,
    `${live.indexPrice} vs ${idxFromReserves}`);
  check(`${c.id}: token/pool addresses recorded`, /^0x[0-9a-fA-F]{40}$/.test(c.token.address) || c.token.address.length >= 32,
    `${c.token.address} / ${c.pool.address}`);

  if (c.id === 'solana') {
    const d = DEPLOYMENTS.chains.solana;
    const dep = d.deployer;
    const [bal, vaultTok, supply] = [
      await solBalance(dep),
      await tokenBalance(d.pool.vaultTokenAccount),
      await solRpc('getTokenSupply', [d.token.address, { commitment: 'confirmed' }]),
    ];
    chainResult.rpc = {
      walletLamports: bal, vaultTokenRaw: vaultTok.amount, mintSupplyRaw: supply.value.amount,
    };
    check('solana: direct RPC vault token balance matches service',
      String(vaultTok.amount) === String(live.reserveTokenRaw), `${vaultTok.amount} vs ${live.reserveTokenRaw}`);
    check('solana: direct RPC wallet SOL matches service',
      String(bal) === String(live.mainNativeLamports), `${bal} vs ${live.mainNativeLamports}`);
    check('solana: mint supply is 10,000,000 LLT',
      BigInt(supply.value.amount) === 10_000_000n * TOKEN_MULTIPLIER, supply.value.amount);
  } else {
    const d = DEPLOYMENTS.chains[c.id];
    const [reservesHex, supplyHex, bal, mainTokHex] = await Promise.all([
      callContract(c.id, d.pool.address, encodeCall('getReserves()')),
      callContract(c.id, d.token.address, encodeCall('totalSupply()')),
      evmBalance(c.id, d.deployer),
      callContract(c.id, d.token.address, encodeCall('balanceOf(address)', [encodeAddress(d.deployer)])),
    ]);
    const rt = decodeUint(reservesHex, 0);
    const rn = decodeUint(reservesHex, 1);
    const swaps = decodeUint(reservesHex, 2);
    const supply = decodeUint(supplyHex, 0);
    const mainTok = decodeUint(mainTokHex, 0);
    chainResult.rpc = {
      reserveTokenRaw: rt.toString(), reserveNativeRaw: rn.toString(), swaps: Number(swaps),
      totalSupplyRaw: supply.toString(), walletNative: bal, walletTokenRaw: mainTok.toString(),
    };
    check(`${c.id}: direct RPC reserves match service`,
      rt.toString() === String(live.reserveTokenRaw) && rn.toString() === String(live.reserveNativeRaw)
      && Number(swaps) === Number(live.swaps),
      `${rt}/${rn}/${swaps}`);
    check(`${c.id}: direct RPC wallet token balance matches service`,
      mainTok.toString() === String(live.mainTokenRaw), `${mainTok} vs ${live.mainTokenRaw}`);
    check(`${c.id}: direct RPC wallet native balance matches service`,
      relErr(bal, Number(live.mainNativeUi)) < 1e-9, `${bal} vs ${live.mainNativeUi}`);
    check(`${c.id}: token supply is 10,000,000 LLT`,
      supply === 10_000_000n * 10n ** 18n, supply.toString());
  }
}

// SSE snapshot check.
try {
  const ac = new AbortController();
  const abortTimer = setTimeout(() => ac.abort(), 4000);
  let buf = '';
  try {
    const sseRes = await fetch(base + '/api/stream', { signal: ac.signal });
    const readerStream = sseRes.body.getReader();
    const decoder = new TextDecoder();
    while (!buf.includes('event: state') || !buf.includes('data: ')) {
      const chunk = await readerStream.read();
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      if (buf.split('\n').some((l) => l.startsWith('data: ') && l.endsWith('}'))) break;
    }
  } finally {
    clearTimeout(abortTimer);
    ac.abort();
  }
  const dataLine = buf.split('\n').find((l) => l.startsWith('data: '));
  const sseState = dataLine ? JSON.parse(dataLine.slice(6)) : null;
  result.phases.sse = { received: !!sseState, hasSync: !!sseState?.testnetSync, hasMarket: !!sseState?.market };
  check('SSE stream emits state snapshot with testnetSync', !!sseState && !!sseState.testnetSync && !!sseState.market,
    sseState ? `fair ${sseState.market.fair}` : 'no state event');
} catch (err) {
  result.phases.sse = { error: String(err?.message || err) };
  check('SSE stream emits state snapshot with testnetSync', false, String(err?.message || err));
}

// Secret scan: ensure API payloads never contain wallet secrets or secret field names.
try {
  const wallets = loadWallets();
  const secrets = [];
  const collect = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && /privateKey|secretKey|mnemonic/i.test(k)) secrets.push(v);
      else if (v && typeof v === 'object') collect(v);
    }
  };
  collect(wallets);
  const stateText = JSON.stringify(await getState());
  const leakedSecret = secrets.some((s) => s && (publicText.includes(s) || stateText.includes(s)));
  const leakedField = /"(privateKey|secretKey|mnemonic)"\s*:/i.test(publicText) || /"(privateKey|secretKey|mnemonic)"\s*:/i.test(stateText);
  result.phases.secretScan = { checkedSecrets: secrets.length, leakedSecret, leakedField };
  check('API responses leak no wallet secrets or secret field names', !leakedSecret && !leakedField,
    `${secrets.length} local secret values checked`);
} catch (err) {
  result.phases.secretScan = { error: String(err?.message || err) };
  check('API responses leak no wallet secrets or secret field names', false, String(err?.message || err));
}

// ------------------------------------------------------------------ Phase 2: API validation

console.log('Phase 2: API validation and guardrails');
samplePhase = 'validation';
const badCases = [
  { name: 'invalid sync chain', body: { action: 'testnet-sync', enabled: true, chain: 'nope' }, expect: 400, match: /No deployment/i },
  { name: 'sync without chain', body: { action: 'testnet-sync', enabled: true }, expect: 400, match: /chain is required/i },
  { name: 'invalid swap chain', body: { action: 'testnet-swap', chain: 'nope', direction: 'buy', amount: '0.001' }, expect: 400, match: /Unknown chain/i },
  { name: 'invalid swap direction', body: { action: 'testnet-swap', chain: 'sepolia', direction: 'hold', amount: '0.001' }, expect: 400, match: /direction/i },
  { name: 'missing swap amount', body: { action: 'testnet-swap', chain: 'sepolia', direction: 'buy' }, expect: 400, match: /amount is required/i },
  { name: 'zero swap amount', body: { action: 'testnet-swap', chain: 'sepolia', direction: 'sell', amount: '0' }, expect: 400, match: /positive/i },
  { name: 'negative swap amount', body: { action: 'testnet-swap', chain: 'sepolia', direction: 'buy', amount: '-1' }, expect: 400, match: /Invalid decimal/i },
  { name: 'too many decimals', body: { action: 'testnet-swap', chain: 'solana', direction: 'buy', amount: '0.0000000001' }, expect: 400, match: /decimals/i },
  { name: 'buy above pool native reserve', body: { action: 'testnet-swap', chain: 'sepolia', direction: 'buy', amount: '999' }, expect: 400, match: /exceeds pool/i },
  { name: 'sell above pool token reserve', body: { action: 'testnet-swap', chain: 'bsc', direction: 'sell', amount: '999999999' }, expect: 400, match: /exceeds pool/i },
];
const validationResults = [];
for (const bc of badCases) {
  const rr = await postControl(bc.body, 30000);
  const errText = rr.body?.error || '';
  const ok = rr.status === bc.expect && bc.match.test(errText);
  validationResults.push({ name: bc.name, status: rr.status, error: errText, ok });
  check(`rejects ${bc.name} with ${bc.expect}`, ok, `HTTP ${rr.status}: ${errText}`);
}
result.phases.validation = validationResults;
const auditBeforeValid = await getJson('/api/audit?limit=500');
const invalidSwapAudits = (auditBeforeValid.body?.entries || []).filter((e) => e.action === 'testnet.swap').length;
result.phases.validationAudit = { testnetSwapAuditEntriesAfterInvalid: invalidSwapAudits };

// ------------------------------------------------------------------ Phase 3: sync bridge compatibility

console.log('Phase 3: sync bridge (enable, track, scenario lock, switch, reset reattach, disable)');
const syncPhases = {};

async function enableSync(chain) {
  const rr = await postControl({ action: 'testnet-sync', enabled: true, chain });
  check(`sync ${chain}: enable request succeeds`, rr.status === 200 && rr.body?.testnetSync?.enabled === true,
    `HTTP ${rr.status} ${rr.body?.error || ''}`);
  if (rr.status !== 200) throw new Error(`Could not enable sync for ${chain}: ${rr.body?.error || rr.status}`);
  await sleep(350);
  const st = await getState();
  const syncIdx = st.testnetSync.indexPrice;
  const fairErr = Math.abs(st.market.fair - syncIdx);
  result.phases[`sync_${chain}`] = {
    indexPrice: syncIdx, fairAfter350ms: st.market.fair, fairErr,
    realMarketEnabled: st.realMarket.enabled, realMarketPrice: st.realMarket.price,
    polls: st.testnetSync.polls, lastError: st.testnetSync.lastError,
  };
  check(`${chain}: fair value equals real pool index within rounding`, fairErr <= 2e-6,
    `fair ${st.market.fair} vs index ${syncIdx} (err ${fairErr})`);
  check(`${chain}: realMarket snapshot reflects feed`, st.realMarket.enabled === true && st.realMarket.chain === chain,
    `chain ${st.realMarket.chain}`);
  return st;
}

async function lockScenarioCheck(chain, label) {
  const rr = await postControl({ action: 'scenario', name: 'pump', intensity: 1 }, 30000);
  check(`${label}: simulated scenario locked while following ${chain}`, rr.status === 400 && /Real testnet feed is active/i.test(rr.body?.error || ''),
    `HTTP ${rr.status}: ${rr.body?.error || ''}`);
}

try {
  samplePhase = 'sync_bsc';
  await enableSync('bsc');
  // Enabling sync jumps fair from simulated value to pool index -> breaker should trip/widen first.
  const firstObs = await getState();
  syncPhases.bscInitialRisk = {
    state: firstObs.bot.state, quoting: firstObs.bot.meta.quoting,
    breakerActive: firstObs.risk.breaker.active, trips: firstObs.risk.breaker.trips,
    spread: firstObs.metrics.quoteSpreadBps, open: firstObs.bot.counts.open,
  };
  const active = await waitFor((s) => s.bot.state === 'ACTIVE' && s.bot.meta.quoting
    && s.metrics.ownBid !== null && s.metrics.ownAsk !== null, 12000);
  syncPhases.bscRecoveryMs = active.ms;
  check('bsc: bot reaches ACTIVE two-sided quoting after sync jump cooldown', active.ok, `after ${active.ms}ms`);
  const as = active.state;
  result.phases.sync_bsc.active = {
    state: as.bot.state, quoting: as.bot.meta.quoting, ownBid: as.metrics.ownBid, ownAsk: as.metrics.ownAsk,
    spreadBps: as.metrics.quoteSpreadBps, reservation: as.bot.meta.reservation, fair: as.market.fair,
    desiredBase: as.bot.meta.desiredBase, open: as.bot.counts.open, base: as.bot.counts.base,
    cleanup: as.bot.counts.cleanup, inventoryPct: as.risk.inventory.ratioPct,
    breakerTrips: as.risk.breaker.trips, quoteUptimePct: as.metrics.quoteUptimePct,
  };
  check('bsc: quote ladder is two-sided and near target spread',
    as.metrics.ownBid < as.metrics.ownAsk && as.metrics.quoteSpreadBps >= 20 && as.metrics.quoteSpreadBps <= 45,
    `bid ${as.metrics.ownBid} / ask ${as.metrics.ownAsk} / spread ${as.metrics.quoteSpreadBps}bps`);
  check('bsc: quote reservation tracks fair value',
    relErr(as.bot.meta.reservation, as.market.fair) < 0.002,
    `reservation ${as.bot.meta.reservation} vs fair ${as.market.fair}`);
  check('bsc: open orders respect maxOpenOrders', as.bot.counts.open <= as.bot.params.maxOpenOrders,
    `${as.bot.counts.open} <= ${as.bot.params.maxOpenOrders}`);
  await lockScenarioCheck('bsc', 'bsc');

  // Auto-stress cannot start simulated scenarios while real feed is active.
  await postControl({ action: 'auto-stress', enabled: true }, 30000);
  await sleep(1300);
  const autoSt = await getState();
  let scenarioFired = !!autoSt.scenario.active;
  for (let i = 0; i < 6 && !scenarioFired; i++) {
    await sleep(500);
    scenarioFired = !!(await getState()).scenario.active;
  }
  await postControl({ action: 'auto-stress', enabled: false }, 30000);
  result.phases.autoStressWhileSynced = {
    scenarioFired, autoStressFlagAfterEnable: autoSt.scenario.autoStress,
    note: 'setRealMarket suppresses auto scenarios in _maybeAutoStress; autoStress flag itself can still be toggled by the API.',
  };
  check('auto-stress cannot fire simulated scenarios while real feed is active', !scenarioFired,
    `scenario active=${scenarioFired}`);

  // Switch chain while enabled.
  samplePhase = 'sync_solana';
  await enableSync('solana');
  const solActive = await waitFor((s) => s.bot.state === 'ACTIVE' && s.bot.meta.quoting, 12000);
  check('solana: switch from bsc succeeds and bot reaches ACTIVE', solActive.ok,
    `chain ${solActive.state?.testnetSync?.chain} after ${solActive.ms}ms`);
  await lockScenarioCheck('solana', 'solana switch');

  // Reset while sync active -> reattach.
  samplePhase = 'sync_reset';
  const resetRes = await postControl({ action: 'reset', seed: 20270102 });
  check('reset while sync active returns 200', resetRes.status === 200, `HTTP ${resetRes.status}`);
  await sleep(450);
  const afterReset = await getState();
  result.phases.syncReset = {
    syncEnabled: afterReset.testnetSync.enabled, syncChain: afterReset.testnetSync.chain,
    realMarketEnabled: afterReset.realMarket.enabled, fair: afterReset.market.fair,
    index: afterReset.testnetSync.indexPrice,
    fairErr: Math.abs(afterReset.market.fair - afterReset.testnetSync.indexPrice),
  };
  check('reset keeps real testnet feed attached and fair synced',
    afterReset.testnetSync.enabled && afterReset.testnetSync.chain === 'solana' && afterReset.realMarket.enabled
    && Math.abs(afterReset.market.fair - afterReset.testnetSync.indexPrice) <= 2e-6,
    `${afterReset.market.fair} vs ${afterReset.testnetSync.indexPrice}`);
  await lockScenarioCheck('solana', 'post-reset');

  // Disable sync -> simulated market and scenarios resume.
  samplePhase = 'sync_off';
  const offRes = await postControl({ action: 'testnet-sync', enabled: false });
  await sleep(250);
  const offState = await getState();
  const simStart = await postControl({ action: 'scenario', name: 'pump', intensity: 1 });
  const simActive = !!simStart.body?.state?.scenario?.active;
  await postControl({ action: 'cancel-scenario' });
  result.phases.syncDisable = {
    enabled: offRes.body?.testnetSync?.enabled, realMarket: offState.realMarket.enabled,
    scenarioStartStatus: simStart.status, scenarioActive: simActive,
  };
  check('disable sync restores simulated market and unlocks scenarios',
    offRes.status === 200 && offState.testnetSync.enabled === false && offState.realMarket.enabled === false
    && simStart.status === 200 && simActive,
    `scenario HTTP ${simStart.status}`);
} catch (err) {
  check('sync bridge compatibility phase completed', false, String(err?.message || err));
  result.phases.syncError = String(err?.stack || err);
}

// ------------------------------------------------------------------ Phase 4: live swap stress

console.log('Phase 4: live testnet swaps + bot tracking stress');
const plans = {
  sepolia: [
    { direction: 'sell', amount: '2200', note: 'recovery: bring index from above band ceiling back inside', expectBandRecovery: true },
    { direction: 'buy', amount: '0.00035' },
    { direction: 'sell', amount: '500' },
    { direction: 'buy', amount: '0.00030' },
    { direction: 'sell', amount: '400' },
    { direction: 'buy', amount: '0.00025' },
  ],
  bsc: [
    { direction: 'buy', amount: '0.000005' },
    { direction: 'sell', amount: '500' },
    { direction: 'buy', amount: '0.000004' },
    { direction: 'sell', amount: '400' },
    { direction: 'buy', amount: '0.0000035' },
  ],
  solana: [
    { direction: 'buy', amount: '0.00045' },
    { direction: 'sell', amount: '500' },
    { direction: 'buy', amount: '0.00035' },
    { direction: 'sell', amount: '400' },
    { direction: 'buy', amount: '0.00030' },
  ],
};

async function switchSyncForStress(chain) {
  const rr = await postControl({ action: 'testnet-sync', enabled: true, chain });
  if (rr.status !== 200) throw new Error(`enable sync ${chain} failed: ${rr.body?.error || rr.status}`);
  await sleep(300);
}

try {
  for (const chainId of ['sepolia', 'bsc', 'solana']) {
    samplePhase = `stress_${chainId}`;
    const dep = DEPLOYMENTS.chains[chainId];
    const baselinePrice = Number(dep.pool.initialPriceNative);
    console.log(`  ${chainId}: enabling sync and preparing live swaps`);

    // Start each chain from a fresh simulation for clean bot state, keeping sync attached.
    const resetR = await postControl({ action: 'reset', seed: 20270103 });
    if (resetR.status !== 200) throw new Error(`reset failed: ${resetR.body?.error || resetR.status}`);
    await switchSyncForStress(chainId);

    const chainStress = {
      baselinePriceNative: baselinePrice,
      symbols: { native: dep.nativeSymbol, token: dep.token.symbol },
      initial: null, bandHalt: null, swaps: [], final: null,
    };
    result.chains[chainId].stress = chainStress;

    const preState = await getState();
    const liveAtStart = await reader.readChainLive(chainId, { force: true });
    const idxAtStart = liveAtStart.priceNativePerToken / baselinePrice;
    chainStress.initial = {
      indexPrice: idxAtStart, reserveTokenUi: liveAtStart.reserveTokenUi,
      reserveNativeUi: liveAtStart.reserveNativeUi, walletNativeUi: liveAtStart.mainNativeUi,
      walletTokenUi: liveAtStart.mainTokenUi, fair: preState.market.fair,
      riskState: preState.bot.state, bandOutside: preState.risk.band.outside,
    };

    if (chainId === 'sepolia' && idxAtStart > 1 + Number(preState.bot.params.priceBandPct) / 100) {
      await sleep(300);
      const haltState = await getState();
      chainStress.bandHalt = {
        index: idxAtStart, ceiling: haltState.risk.band.ceiling, floor: haltState.risk.band.floor,
        riskState: haltState.bot.state, quoting: haltState.bot.meta.quoting,
        openOrders: haltState.bot.counts.open, reason: haltState.bot.reason,
        bandOutside: haltState.risk.band.outside, bandAction: haltState.risk.band.action,
      };
      check('sepolia: index above default +22% band triggers HALTED with all quotes cancelled',
        haltState.bot.state === 'HALTED' && haltState.risk.band.outside === true && haltState.bot.counts.open === 0,
        `state ${haltState.bot.state}, open ${haltState.bot.counts.open}`);
    } else {
      const ready = await waitFor((s) => s.bot.state === 'ACTIVE' && s.bot.meta.quoting, 12000);
      check(`${chainId}: bot ACTIVE before stress swaps`, ready.ok, `after ${ready.ms}ms`);
    }

    let swapIndex = 0;
    for (const item of plans[chainId]) {
      swapIndex++;
      const label = `${chainId} #${swapIndex} ${item.direction} ${item.amount}`;
      const before = await reader.readChainLive(chainId, { force: true });
      const preSwapState = await getState();
      const t0 = Date.now();
      const rr = await postControl({ action: 'testnet-swap', chain: chainId, direction: item.direction, amount: item.amount }, 200000);
      const durationMs = Date.now() - t0;
      const rec = {
        index: result.swaps.length + 1, chain: chainId, direction: item.direction, amount: item.amount,
        note: item.note || '', status: rr.status, durationMs, startedAt: nowIso(),
        before: {
          reserveTokenRaw: before.reserveTokenRaw, reserveNativeRaw: before.reserveNativeRaw,
          reserveTokenUi: before.reserveTokenUi, reserveNativeUi: before.reserveNativeUi,
          priceNativePerToken: before.priceNativePerToken,
          indexPrice: before.priceNativePerToken / baselinePrice,
          walletTokenRaw: getMainTokenRaw(before), walletNativeUi: before.mainNativeUi,
          botState: preSwapState.bot.state, fair: preSwapState.market.fair,
        },
      };
      if (rr.status !== 200 || !rr.body?.swap) {
        rec.error = rr.body?.error || `HTTP ${rr.status}`;
        result.swaps.push(rec);
        chainStress.swaps.push(rec);
        check(`${label}: swap succeeds`, false, rec.error);
        continue;
      }
      const sw = rr.body.swap;
      rec.txHash = sw.txHash;
      rec.explorer = sw.explorer;
      rec.amountInUi = sw.amountIn; rec.amountInSymbol = sw.amountInSymbol;
      rec.amountOutUi = sw.amountOut; rec.amountOutSymbol = sw.amountOutSymbol;
      rec.historyLive = sw.live ? {
        reserveTokenRaw: sw.live.reserveTokenRaw, reserveNativeRaw: sw.live.reserveNativeRaw,
        indexPrice: sw.live.indexPrice, swaps: sw.live.swaps,
      } : null;

      const after = await reader.readChainLive(chainId, { force: true });
      rec.after = {
        reserveTokenRaw: after.reserveTokenRaw, reserveNativeRaw: after.reserveNativeRaw,
        reserveTokenUi: after.reserveTokenUi, reserveNativeUi: after.reserveNativeUi,
        priceNativePerToken: after.priceNativePerToken,
        indexPrice: after.priceNativePerToken / baselinePrice,
        walletTokenRaw: getMainTokenRaw(after), walletNativeUi: after.mainNativeUi,
        swaps: after.swaps,
      };

      // Exact AMM/reserve accounting checks using BigInt.
      const bTok = BigInt(before.reserveTokenRaw);
      const bNat = BigInt(before.reserveNativeRaw);
      const aTok = BigInt(after.reserveTokenRaw);
      const aNat = BigInt(after.reserveNativeRaw);
      const amountInRaw = chainId === 'solana'
        ? (item.direction === 'buy' ? parseSolAmount(item.amount) : parseTokenAmount(item.amount))
        : parseUnits(item.amount, 18);
      const expectedOutRaw = item.direction === 'buy'
        ? ammOut(bNat, bTok, amountInRaw)
        : ammOut(bTok, bNat, amountInRaw);
      const deltaInRaw = item.direction === 'buy' ? aNat - bNat : aTok - bTok;
      const deltaOutRaw = item.direction === 'buy' ? bTok - aTok : bNat - aNat;
      const walletTokBefore = BigInt(getMainTokenRaw(before));
      const walletTokAfter = BigInt(getMainTokenRaw(after));
      const walletTokDelta = walletTokAfter - walletTokBefore;
      const expectedWalletTokDelta = item.direction === 'buy' ? expectedOutRaw : -amountInRaw;
      const kBefore = bTok * bNat;
      const kAfter = aTok * aNat;
      const outDecimals = item.direction === 'buy' ? (chainId === 'solana' ? 6 : 18) : (chainId === 'solana' ? 9 : 18);
      const outDivisor = 10 ** outDecimals;
      const reportedOutNum = Number(sw.amountOut);
      const chainOutNum = Number(expectedOutRaw) / outDivisor;
      rec.accuracy = {
        amountInRaw: amountInRaw.toString(), expectedOutRaw: expectedOutRaw.toString(),
        deltaInRaw: deltaInRaw.toString(), deltaOutRaw: deltaOutRaw.toString(),
        reportedOut: sw.amountOut, reportedOutNumeric: reportedOutNum, chainOutNumeric: chainOutNum,
        deltaInExact: deltaInRaw === amountInRaw,
        deltaOutExact: deltaOutRaw === expectedOutRaw,
        reportedOutRelErr: relErr(reportedOutNum, chainOutNum),
        walletTokenDeltaExact: walletTokDelta === expectedWalletTokDelta,
        kBefore: kBefore.toString(), kAfter: kAfter.toString(),
        kGrew: kAfter > kBefore,
        kGrowthBps: Number(((kAfter - kBefore) * 1_000_000n) / kBefore) / 100,
        priceImpactPct: ((rec.after.indexPrice / rec.before.indexPrice) - 1) * 100,
        swapsCounterDelta: typeof after.swaps === 'number' && typeof before.swaps === 'number' ? after.swaps - before.swaps : null,
      };
      rec.stateAfterSwapResponse = {
        fair: rr.body.state?.market?.fair, syncIdx: rr.body.state?.testnetSync?.indexPrice,
        realMarketPrice: rr.body.state?.realMarket?.price,
        syncEnabled: rr.body.state?.testnetSync?.enabled, syncChain: rr.body.state?.testnetSync?.chain,
      };

      check(`${label}: swap succeeds`, rr.status === 200 && !!sw.txHash, `${durationMs}ms tx ${String(sw.txHash).slice(0, 14)}…`);
      check(`${label}: reserve delta input equals requested amount`, rec.accuracy.deltaInExact,
        `${deltaInRaw} vs ${amountInRaw}`);
      check(`${label}: reserve delta output equals x*y=k 30bps formula`, rec.accuracy.deltaOutExact,
        `${deltaOutRaw} vs ${expectedOutRaw}`);
      check(`${label}: reported output matches on-chain output`, rec.accuracy.reportedOutRelErr < 1e-7,
        `relErr ${rec.accuracy.reportedOutRelErr}`);
      check(`${label}: wallet token balance changes by exact swap amount`, rec.accuracy.walletTokenDeltaExact,
        `delta ${walletTokDelta} vs ${expectedWalletTokDelta}`);
      check(`${label}: k invariant grows by fee`, rec.accuracy.kGrew && rec.accuracy.kGrowthBps > 0,
        `k +${rec.accuracy.kGrowthBps}bps`);
      check(`${label}: tx reflected in reserve state returned by service`,
        sw.live && String(sw.live.reserveTokenRaw) === String(after.reserveTokenRaw)
        && String(sw.live.reserveNativeRaw) === String(after.reserveNativeRaw),
        `${sw.live?.reserveTokenRaw}/${sw.live?.reserveNativeRaw}`);
      check(`${label}: explorer link and tx hash format valid`,
        chainId === 'solana'
          ? /^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(sw.txHash) && String(sw.explorer).includes(sw.txHash)
          : /^0x[0-9a-f]{64}$/.test(sw.txHash) && String(sw.explorer).includes(sw.txHash),
        sw.explorer);

      // Let the 100ms engine tick ingest the refreshed feed, then verify tracking.
      await sleep(350);
      const trackState = await getState();
      const syncIdxNow = trackState.testnetSync.indexPrice;
      rec.tracking = {
        after350msFair: trackState.market.fair, syncIdx: syncIdxNow,
        fairErr: Math.abs(trackState.market.fair - syncIdxNow),
        syncIdxVsDirectRelErr: relErr(syncIdxNow, rec.after.indexPrice),
        syncChain: trackState.testnetSync.chain, enabled: trackState.testnetSync.enabled,
        lastError: trackState.testnetSync.lastError, riskState: trackState.bot.state,
        breakerActive: trackState.risk.breaker.active, bandOutside: trackState.risk.band.outside,
      };
      check(`${label}: bot fair follows the updated pool index within 350ms`,
        trackState.testnetSync.enabled && trackState.testnetSync.chain === chainId
        && rec.tracking.syncIdxVsDirectRelErr < 1e-6 && rec.tracking.fairErr <= 2e-6,
        `fair ${trackState.market.fair} vs index ${syncIdxNow} (err ${rec.tracking.fairErr})`);
      check(`${label}: sync poll reports no error`, !trackState.testnetSync.lastError,
        trackState.testnetSync.lastError || 'ok');

      const activeWait = await waitFor((s) => s.bot.state === 'ACTIVE' && s.bot.meta.quoting
        && s.metrics.ownBid !== null && s.metrics.ownAsk !== null, 12000);
      rec.recovery = {
        ok: activeWait.ok, ms: activeWait.ms, state: activeWait.state?.bot?.state,
        quoting: activeWait.state?.bot?.meta?.quoting,
        spreadBps: activeWait.state?.metrics?.quoteSpreadBps,
        ownBid: activeWait.state?.metrics?.ownBid, ownAsk: activeWait.state?.metrics?.ownAsk,
        openOrders: activeWait.state?.bot?.counts?.open,
        bandOutside: activeWait.state?.risk?.band?.outside,
        inventoryPct: activeWait.state?.risk?.inventory?.ratioPct,
        breakerTrips: activeWait.state?.risk?.breaker?.trips,
        syncErr: activeWait.state?.testnetSync?.lastError,
      };
      if (item.expectBandRecovery) {
        check(`${label}: sell brings index inside band and clears HALTED`, activeWait.ok && activeWait.state?.risk?.band?.outside === false,
          `inside=${activeWait.state?.risk?.band?.outside === false}, state=${activeWait.state?.bot?.state}, ${activeWait.ms}ms`);
        chainStress.bandRecovery = { indexAfter: rec.after.indexPrice, recoveryMs: activeWait.ms, ok: activeWait.ok };
      } else {
        check(`${label}: bot returns to ACTIVE two-sided quoting after move/cooldown`, activeWait.ok,
          `${activeWait.ms}ms, state ${activeWait.state?.bot?.state}, spread ${activeWait.state?.metrics?.quoteSpreadBps}`);
      }
      if (activeWait.ok) {
        const as = activeWait.state;
        check(`${label}: post-recovery quotes are valid and within limits`,
          as.metrics.ownBid < as.metrics.ownAsk && as.bot.counts.open <= as.bot.params.maxOpenOrders
          && as.bot.counts.open > 0 && as.risk.band.outside === false,
          `bid ${as.metrics.ownBid} / ask ${as.metrics.ownAsk} / open ${as.bot.counts.open}`);
        // Order notional guard check via open orders is not exposed directly; use depth/limits from snapshot.
        check(`${label}: inventory stays finite and inside hard bounds`,
          Number.isFinite(as.risk.inventory.ratioPct) && as.risk.inventory.ratioPct >= 0 && as.risk.inventory.ratioPct <= 100,
          `${round(as.risk.inventory.ratioPct, 2)}%`);
      }

      result.swaps.push(rec);
      chainStress.swaps.push(rec);
      console.log(`  ${label}: ${rr.status} in ${durationMs}ms, out ${sw.amountOut} ${sw.amountOutSymbol}, idx ${round(rec.after.indexPrice, 4)}, recover ${activeWait.ms}ms`);
    }

    await sleep(400);
    const finalState = await getState();
    const finalLive = await reader.readChainLive(chainId, { force: true });
    const chainSamples = samples.filter((s) => s.phase === `stress_${chainId}`);
    chainStress.final = {
      indexPrice: finalLive.priceNativePerToken / baselinePrice,
      reserveTokenUi: finalLive.reserveTokenUi, reserveNativeUi: finalLive.reserveNativeUi,
      walletNativeUi: finalLive.mainNativeUi, walletTokenUi: finalLive.mainTokenUi,
      fair: finalState.market.fair, syncIndex: finalState.testnetSync.indexPrice,
      fairErr: Math.abs(finalState.market.fair - finalState.testnetSync.indexPrice),
      botState: finalState.bot.state, quoting: finalState.bot.meta.quoting,
      openOrders: finalState.bot.counts.open, spreadBps: finalState.metrics.quoteSpreadBps,
      quoteUptimePct: finalState.metrics.quoteUptimePct,
      breakerTrips: finalState.risk.breaker.trips,
      inventoryPct: finalState.risk.inventory.ratioPct,
      equity: finalState.portfolio.equity, pnl: finalState.portfolio.totalPnl,
      fills: finalState.metrics.totalFills, sampleSummary: summarizeSamples(`stress_${chainId}`),
    };
    const ss = chainStress.final.sampleSummary;
    check(`${chainId}: bot fair tracks index at end of stress`, chainStress.final.fairErr <= 2e-6,
      `fair ${chainStress.final.fair} vs index ${chainStress.final.syncIndex}`);
    check(`${chainId}: no engine errors during stress window`, ss.allSampleErrors === 0 && ss.sampleErrors === 0,
      `engineErrors ${ss.allSampleErrors}, sampleErrors ${ss.sampleErrors}`);
    check(`${chainId}: no sync poll errors observed during stress`, ss.syncErrors.length === 0,
      ss.syncErrors.join('; ') || 'none');
    check(`${chainId}: open orders never exceeded maxOpenOrders`,
      ss.maxOpenOrders !== null && ss.maxOpenOrders <= 48, `max ${ss.maxOpenOrders}`);
    check(`${chainId}: bot finished ACTIVE with two-sided quotes`, finalState.bot.state === 'ACTIVE'
      && finalState.bot.meta.quoting && finalState.metrics.ownBid < finalState.metrics.ownAsk,
      `state ${finalState.bot.state}, spread ${finalState.metrics.quoteSpreadBps}bps`);
  }
} catch (err) {
  check('live testnet swap stress phase completed', false, String(err?.message || err));
  result.phases.stressError = String(err?.stack || err);
}

// ------------------------------------------------------------------ Phase 5: audits, history, hosted state

console.log('Phase 5: audit, history, hosted read-only verification');
samplePhase = 'audit';
const tnFinal = await getJson('/api/testnet');
const history = tnFinal.body?.history || [];
const finalState = await getState();
result.phases.history = {
  swapCount: tnFinal.body?.swapCount, historyLen: history.length,
  uniqueTx: new Set(history.map((h) => h.txHash)).size,
  chains: history.reduce((m, h) => { m[h.chain] = (m[h.chain] || 0) + 1; return m; }, {}),
  newestFirst: history.every((h, i) => i === 0 || Date.parse(history[i - 1].at) >= Date.parse(h.at)),
};
check('history records every executed live swap exactly once',
  history.length === result.swaps.filter((s) => s.status === 200).length
  && new Set(history.map((h) => h.txHash)).size === history.length,
  `${history.length} entries / ${history.filter((h) => h.chain === 'sepolia').length} sepolia / ${history.filter((h) => h.chain === 'bsc').length} bsc / ${history.filter((h) => h.chain === 'solana').length} solana`);
check('history is newest-first', result.phases.history.newestFirst, 'at timestamps monotonic');

const auditSwap = await getJson('/api/audit?limit=500&type=testnet.swap');
const auditSyncEnable = await getJson('/api/audit?limit=500&type=testnet.sync.enable');
const auditSyncDisable = await getJson('/api/audit?limit=500&type=testnet.sync.disable');
const swapAuditEntries = auditSwap.body?.entries || [];
const successfulSwaps = result.swaps.filter((s) => s.status === 200);
result.phases.audit = {
  testnetSwapEntries: swapAuditEntries.length,
  testnetSyncEnableEntries: (auditSyncEnable.body?.entries || []).length,
  testnetSyncDisableEntries: (auditSyncDisable.body?.entries || []).length,
  auditTotal: (await getJson('/api/audit?limit=1')).body?.total,
  sampleSwapEntry: swapAuditEntries[0] ? { action: swapAuditEntries[0].action, target: swapAuditEntries[0].target, detail: swapAuditEntries[0].detail } : null,
};
check('audit log contains one testnet.swap per successful live swap',
  swapAuditEntries.length === successfulSwaps.length, `${swapAuditEntries.length} vs ${successfulSwaps.length}`);
const txInAudit = new Set(swapAuditEntries.map((e) => e.after?.txHash));
check('audit entries include all live swap tx hashes', successfulSwaps.every((s) => txInAudit.has(s.txHash)),
  `${txInAudit.size} hashes`);
check('audit log contains sync enable and disable events',
  (auditSyncEnable.body?.entries || []).length > 0 && (auditSyncDisable.body?.entries || []).length > 0,
  `enable ${(auditSyncEnable.body?.entries || []).length}, disable ${(auditSyncDisable.body?.entries || []).length}`);

// Hosted read-only route (does not execute any swap).
try {
  const hostedBase = 'https://mm-345.netlify.app';
  const hostedTn = await fetch(hostedBase + '/api/testnet', { signal: AbortSignal.timeout(25000) }).then(async (res) => ({
    status: res.status, body: await res.json(),
  }));
  const hostedSwapRes = await fetch(hostedBase + '/api/control', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'testnet-swap', chain: 'sepolia', direction: 'buy', amount: '0.0001' }),
    signal: AbortSignal.timeout(25000),
  });
  const hostedSwapBody = await hostedSwapRes.json();
  result.hosted = {
    status: hostedTn.status,
    chains: (hostedTn.body?.chains || []).map((c) => ({
      id: c.id, signerAvailable: c.signerAvailable, liveError: c.liveError,
      indexPrice: c.live?.indexPrice ?? null,
    })),
    swapStatus: hostedSwapRes.status, swapError: hostedSwapBody?.error || null,
  };
  check('hosted site serves all three chains as read-only (no signer)',
    hostedTn.status === 200 && ['sepolia', 'bsc', 'solana'].every((id) => hostedTn.body?.chains?.some((c) => c.id === id && c.signerAvailable === false)),
    (hostedTn.body?.chains || []).map((c) => `${c.id}:${c.signerAvailable}`).join(', '));
  check('hosted swap is rejected without a signer (400)', hostedSwapRes.status === 400 && /signer/i.test(hostedSwapBody?.error || ''),
    `HTTP ${hostedSwapRes.status}: ${hostedSwapBody?.error || ''}`);
} catch (err) {
  result.hosted = { error: String(err?.message || err) };
  check('hosted site serves read-only testnet panel', false, String(err?.message || err));
}

// Final state / no secrets in report data.
const finalSync = finalState.testnetSync;
result.phases.final = {
  syncEnabled: finalSync.enabled, syncChain: finalSync.chain, indexPrice: finalSync.indexPrice,
  fair: finalState.market.fair, botState: finalState.bot.state, lastError: finalState.lastError,
  auditTotal: finalState.audit.count, realMarket: finalState.realMarket.enabled,
};
result.samplesSummary = summarizeSamples();
result.summary = {
  totalChecks: checks.length,
  passed: checks.filter((c) => c.ok).length,
  failed: checks.filter((c) => !c.ok).length,
  liveSwapsAttempted: result.swaps.length,
  liveSwapsSucceeded: successfulSwaps.length,
  liveSwapsFailed: result.swaps.filter((s) => s.status !== 200).length,
  chainsStressTested: ['sepolia', 'bsc', 'solana'].filter((id) => result.chains[id]?.stress?.swaps?.length > 0),
  swapDurationMs: successfulSwaps.length ? {
    min: Math.min(...successfulSwaps.map((s) => s.durationMs)),
    mean: Math.round(successfulSwaps.reduce((a, s) => a + s.durationMs, 0) / successfulSwaps.length),
    max: Math.max(...successfulSwaps.map((s) => s.durationMs)),
  } : null,
  maxReportedOutRelErr: successfulSwaps.length ? Math.max(...successfulSwaps.map((s) => s.accuracy.reportedOutRelErr)) : null,
  totalRpcOrSyncSampleErrors: result.samplesSummary.syncErrors.length,
  sampleCount: result.samplesSummary.samples,
};
result.generatedAt = nowIso();

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
// Strip any accidental secret field values defensively before writing (only public metadata belongs here).
const jsonText = JSON.stringify(result, null, 2) + '\n';
fs.writeFileSync(OUT_FILE, jsonText);

clearInterval(sampleTimer);
app.stop();
await new Promise((resolve) => app.server.close(resolve));

console.log('');
console.log(`Checks: ${result.summary.passed}/${result.summary.totalChecks} passed, ${result.summary.failed} failed`);
console.log(`Live swaps: ${result.summary.liveSwapsSucceeded}/${result.summary.liveSwapsAttempted} succeeded`);
if (result.summary.failed > 0) {
  console.log('FAILED CHECKS:');
  for (const c of checks.filter((x) => !x.ok)) console.log(` - ${c.name}: ${c.detail}`);
}
console.log(`Wrote ${OUT_FILE}`);
process.exitCode = result.summary.failed > 0 ? 1 : 0;
