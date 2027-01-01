import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { Simulation } from '../src/engine/simulation.js';
import {
  keccak256Hex, evmAddressFromPrivateKey, signLegacyTx, parseUnits, formatUnits,
  encodeTokenConstructorArgs, functionSelector, encodeUint, loadEvmSigner,
} from '../src/testnet/evm.js';
import { base58Encode, base58Decode } from '../src/testnet/base58.js';
import {
  generateSolanaKeypair, parseSolAmount, parseTokenAmount, TOKEN_MULTIPLIER, FEE_BPS, loadSolanaSigners,
} from '../src/testnet/solana.js';
import { TestnetService } from '../src/testnet/service.js';
import { TESTNET_STRESS_REPORT } from '../src/shared/testnetReport.js';

test('testnet evm: keccak selectors, address derivation, EIP-155 signing vector and ABI units', () => {
  assert.equal(functionSelector('transfer(address,uint256)'), 'a9059cbb');
  assert.equal(functionSelector('swapNativeForToken(uint256)').length, 8);
  assert.equal(keccak256Hex(Buffer.from('')).slice(0, 18), '0xc5d2460186f7233c');
  assert.equal(evmAddressFromPrivateKey('0x' + '0'.repeat(63) + '1'), '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf');

  // Official EIP-155 example transaction: nonce 9, 20 gwei, 21000 gas, 1 ETH, chainId 1, key 0x4646...46.
  const tx = signLegacyTx({
    nonce: 9n, gasPrice: 20_000_000_000n, gasLimit: 21000n,
    to: '0x3535353535353535353535353535353535353535', value: 10n ** 18n, data: '0x',
    chainId: 1, privateKey: '0x' + '46'.repeat(32),
  });
  assert.equal(
    tx.raw,
    '0xf86c098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a76400008025a028ef61340bd939bc2195fe537567866003e1a15d3c71ff63e1590620aa636276a067cbe9d8997f761aecb703304b3800ccf555c9f3dc64214b297fb1966a3b6d83',
  );
  assert.match(tx.hash, /^0x[0-9a-f]{64}$/);

  assert.equal(parseUnits('1.25', 18), 1_250_000_000_000_000_000n);
  assert.equal(formatUnits(1_250_000_000_000_000_000n, 18), '1.25');
  assert.throws(() => parseUnits('-1', 18));
  const args = encodeTokenConstructorArgs('LadderLab Test Token', 'LLT', 10n ** 25n, '0x959B6791A47Cb5516Be31759773B99E18E5A7EB2');
  assert.equal(args.length % 64, 0);
  assert.equal(args.slice(3 * 64, 4 * 64).toLowerCase(), '0'.repeat(24) + '959b6791a47cb5516be31759773b99e18e5a7eb2');
  assert.equal(encodeUint(30).length, 64);
});

test('testnet solana: base58 roundtrip, wallet generation and decimal parsing', () => {
  const raw = Buffer.from('LadderLab devnet test payload 123');
  assert.deepEqual(Buffer.from(base58Decode(base58Encode(raw))), raw);
  const kp = generateSolanaKeypair();
  assert.ok(kp.address.length >= 32 && kp.address.length <= 44);
  assert.equal(base58Decode(kp.secretKey).length, 64);
  assert.equal(parseSolAmount('0.02'), 20_000_000n);
  assert.equal(parseTokenAmount('1500'), 1500n * TOKEN_MULTIPLIER);
  assert.throws(() => parseSolAmount('abc'));
  assert.equal(FEE_BPS, 30);
});

test('testnet signers: hosted runtime never reads local wallet files, env keys still work', () => {
  const keys = ['TESTNET_EVM_PRIVATE_KEY', 'TESTNET_SEPOLIA_PRIVATE_KEY', 'TESTNET_BSC_PRIVATE_KEY',
    'TESTNET_SOLANA_SECRET_KEY', 'TESTNET_SOLANA_VAULT_SECRET_KEY', 'NETLIFY'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys.slice(0, 5)) delete process.env[k];
    process.env.NETLIFY = 'true';
    assert.equal(loadEvmSigner('sepolia'), null);
    assert.equal(loadEvmSigner('bsc'), null);
    assert.equal(loadSolanaSigners(), null);
    process.env.TESTNET_SEPOLIA_PRIVATE_KEY = '0x' + '11'.repeat(32);
    const signer = loadEvmSigner('sepolia');
    assert.equal(signer.source, 'env');
    assert.match(signer.address, /^0x[0-9a-fA-F]{40}$/);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test('testnet service: deployment descriptors are public-only and normalized index starts at 1', () => {
  const svc = new TestnetService();
  const state = svc.deployments();
  for (const id of ['sepolia', 'bsc', 'solana']) {
    const d = svc.descriptor(id);
    assert.ok(d, `${id} deployment recorded`);
    assert.equal(d.supportsSwaps, true);
    assert.ok(d.pool.address && d.token.address);
    assert.ok(d.initialPriceNative > 0);
    const json = JSON.stringify(d);
    assert.doesNotMatch(json, /privateKey|secretKey|seed/i);
    const normalized = svc.normalizedPrice(id, { priceNativePerToken: d.initialPriceNative * 1.25 });
    assert.equal(normalized.price, 1.25);
    assert.equal(normalized.baselinePriceNative, d.initialPriceNative);
  }
  assert.equal(svc.descriptor('unknown'), null);
  assert.throws(() => svc.normalizedPrice('sepolia', { priceNativePerToken: 0 }), /baseline/i);
});

test('testnet report: embedded web report matches checked-in stress evidence and exposes no secrets', async () => {
  const fs = await import('node:fs');
  const docs = JSON.parse(fs.readFileSync(new URL('../docs/testnet-stress-results.json', import.meta.url), 'utf8'));
  assert.equal(TESTNET_STRESS_REPORT.status, 'PASS');
  assert.equal(TESTNET_STRESS_REPORT.summary.totalChecks, 289);
  assert.equal(TESTNET_STRESS_REPORT.summary.passed, 289);
  assert.equal(TESTNET_STRESS_REPORT.summary.liveSwapsSucceeded, 16);
  assert.equal(TESTNET_STRESS_REPORT.swaps.length, 16);
  assert.equal(TESTNET_STRESS_REPORT.chains.sepolia.token, docs.chains.sepolia.token);
  assert.equal(TESTNET_STRESS_REPORT.chains.bsc.pool, docs.chains.bsc.pool);
  assert.equal(TESTNET_STRESS_REPORT.chains.solana.pool, docs.chains.solana.pool);
  assert.match(TESTNET_STRESS_REPORT.markdown, /^# LadderLab Testnet Stress/);
  assert.match(TESTNET_STRESS_REPORT.markdown, /## Verdict/);
  assert.ok(TESTNET_STRESS_REPORT.headline.some((h) => h.label === 'Verdict' && h.value === 'PASS'));
  // Structured report fields must not contain secret fields/values (the Markdown prose may mention the words).
  const structured = JSON.stringify({ ...TESTNET_STRESS_REPORT, markdown: undefined });
  assert.doesNotMatch(structured, /privateKey|secretKey|mnemonic/i);
  // The in-app raw-evidence link targets the report endpoint, not a local docs path.
  assert.doesNotMatch(TESTNET_STRESS_REPORT.markdown, /\]\(testnet-stress-results\.json\)/);
  assert.match(TESTNET_STRESS_REPORT.markdown, /\]\(\/api\/testnet\/report\)/);
});

test('testnet service: chart history seeds real stress swaps and records live samples/events', async () => {
  const svc = new TestnetService();
  const sepolia = svc.chartHistory.get('sepolia');
  assert.ok(sepolia.length >= 6);
  assert.equal(sepolia.filter((p) => p.event && p.event.kind === 'swap').length, 6);
  assert.equal(svc.chartHistory.get('bsc').filter((p) => p.event).length, 5);
  assert.equal(svc.chartHistory.get('solana').filter((p) => p.event).length, 5);

  // A live read adds a normalized-index sample; a confirmed swap attaches its event marker.
  const before = sepolia.length;
  svc.recordChartSample('sepolia', {
    priceNativePerToken: 5e-7, reserveTokenUi: '100', reserveNativeUi: '0.00005',
  }, { source: 'test' });
  assert.equal(sepolia.length, before + 1);
  assert.equal(sepolia[sepolia.length - 1].indexPrice, 1);
  const entry = {
    id: 99, direction: 'buy', amountInUi: '0.1', amountInSymbol: 'ETH', amountOut: '10', amountOutSymbol: 'LLT',
    txHash: '0x' + '12'.repeat(32), explorer: 'https://example.test/tx/1', live: { indexPrice: 1.05 },
  };
  svc.attachSwapEvent('sepolia', entry, { priceNativePerToken: 5.25e-7, reserveTokenUi: '90', reserveNativeUi: '0.000055', indexPrice: 1.05 });
  const last = sepolia[sepolia.length - 1];
  assert.equal(last.event.txHash, entry.txHash);
  assert.equal(last.source, 'swap');
  assert.equal(last.event.direction, 'buy');

  // getState returns the bounded chart history for all chains (stub chain readers: no live RPC).
  svc.readEvmLive = async () => ({
    reserveTokenUi: '100', reserveNativeUi: '0.00005', priceNativePerToken: 5e-7,
    reserveToken: 100, reserveNative: 0.00005, swaps: 1, mainNativeUi: '1', mainNative: 1, updatedAt: new Date().toISOString(),
  });
  svc.readSolanaLive = async () => ({
    reserveTokenUi: '100', reserveNative: '0.0001', priceNativePerToken: 1e-6,
    reserveToken: 100, mainNative: '1', updatedAt: new Date().toISOString(),
  });
  const state = await svc.getState();
  for (const id of ['sepolia', 'bsc', 'solana']) {
    assert.ok(Array.isArray(state.chartHistory[id]) && state.chartHistory[id].length > 0, `${id} chart history returned`);
  }
  assert.ok(state.chartHistory.sepolia.some((p) => p.event && p.event.txHash === entry.txHash));
});

test('engine: real testnet price feed drives fair value and blocks simulated scenarios until disabled', () => {
  const sim = new Simulation({ seed: 7 });
  sim.step();
  const before = sim.getSnapshot();
  assert.equal(before.realMarket.enabled, false);

  sim.setRealMarket({
    enabled: true, chain: 'sepolia', source: 'Ethereum Sepolia pool 0xpool',
    price: 1.12, rawPrice: 5.6e-7, priceNativePerToken: 5.6e-7, baselinePriceNative: 5e-7,
    reserveToken: '9000', reserveNative: '0.0112', swaps: 3,
  });
  for (let i = 0; i < 4; i++) sim.step();
  const snap = sim.getSnapshot();
  assert.equal(snap.realMarket.enabled, true);
  assert.equal(snap.realMarket.chain, 'sepolia');
  assert.ok(Math.abs(snap.market.fair - 1.12) < 1e-9, `fair follows real pool price (${snap.market.fair})`);
  assert.throws(() => sim.startScenario('pump', { intensity: 1 }), /Real testnet feed is active/);

  // Feed updates keep steering fair value.
  sim.setRealMarket({ enabled: true, chain: 'sepolia', price: 0.94, rawPrice: 4.7e-7, priceNativePerToken: 4.7e-7 });
  sim.step();
  assert.ok(Math.abs(sim.getSnapshot().market.fair - 0.94) < 1e-9);

  sim.setRealMarket(null);
  sim.step();
  const off = sim.getSnapshot();
  assert.equal(off.realMarket.enabled, false);
  assert.doesNotThrow(() => sim.startScenario('pump', { intensity: 1 }));
  sim.cancelScenario();
});

test('api testnet: state, swaps, sync bridge enable/disable and scenario lock (injected testnet service)', async () => {
  const baseline = 5e-7;
  let rawPrice = baseline;
  let swapCalls = 0;
  const fake = {
    descriptor(chain) {
      if (chain !== 'sepolia') return null;
      return { id: 'sepolia', name: 'Ethereum Sepolia', initialPriceNative: baseline, pool: { address: '0xpool' } };
    },
    deployments() {
      return { chains: { sepolia: { name: 'Ethereum Sepolia', pool: { address: '0xpool' } } } };
    },
    async readChainLive() {
      return {
        reserveTokenUi: '10000', reserveNativeUi: String(rawPrice * 10000), priceNativePerToken: rawPrice,
        reserveToken: 10000, reserveNative: rawPrice * 10000, swaps: swapCalls, updatedAt: new Date().toISOString(),
      };
    },
    normalizedPrice(chain, live) {
      return { price: live.priceNativePerToken / baseline, rawPrice: live.priceNativePerToken, baselinePriceNative: baseline };
    },
    async swap({ chain, direction, amount }) {
      if (chain !== 'sepolia') throw new Error('unknown chain');
      if (direction === 'sell' && amount === 'bad') throw new Error('amount must be positive');
      swapCalls++;
      rawPrice = direction === 'buy' ? baseline * 1.1 : baseline * 0.9;
      return {
        txHash: '0x' + 'ab'.repeat(32), explorer: 'https://sepolia.etherscan.io/tx/0x' + 'ab'.repeat(32),
        amountInUi: amount, amountInSymbol: direction === 'buy' ? 'ETH' : 'LLT',
        amountOutUi: '100', amountOutSymbol: direction === 'buy' ? 'LLT' : 'ETH',
      };
    },
    async getState() {
      return { ok: true, generatedAt: new Date().toISOString(), note: 'testnet only', chains: [{ id: 'sepolia', live: await this.readChainLive() }], history: [], swapCount: 0 };
    },
  };
  const app = createApp({ autoStart: false, testnet: fake, seed: 11 });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (body) => {
    const res = await fetch(`${base}/api/control`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    const tn = await (await fetch(`${base}/api/testnet`)).json();
    assert.equal(tn.ok, true);
    assert.equal(tn.chains[0].id, 'sepolia');
    assert.equal(tn.sync.enabled, false);

    // The stress report is served to the web app as JSON + downloadable Markdown.
    const reportRes = await fetch(`${base}/api/testnet/report`);
    assert.equal(reportRes.status, 200);
    const reportBody = await reportRes.json();
    assert.equal(reportBody.ok, true);
    assert.equal(reportBody.report.status, 'PASS');
    assert.equal(reportBody.report.swaps.length, 16);
    const mdRes = await fetch(`${base}/api/testnet/report.md`);
    assert.equal(mdRes.status, 200);
    assert.match(mdRes.headers.get('content-type'), /text\/markdown/);
    const md = await mdRes.text();
    assert.match(md, /^# LadderLab Testnet Stress/);

    // Invalid testnet controls fail cleanly.
    let r = await post({ action: 'testnet-sync', enabled: true, chain: 'nope' });
    assert.equal(r.status, 400);
    r = await post({ action: 'testnet-swap', chain: 'sepolia', direction: 'buy', amount: '0.001' });
    assert.equal(r.status, 200);
    assert.equal(r.body.swap.txHash, '0x' + 'ab'.repeat(32));
    assert.equal(r.body.state.bot.params && r.body.state.testnetSync.enabled, false);
    r = await post({ action: 'testnet-swap', chain: 'sepolia', direction: 'sell', amount: 'bad' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /positive/i);

    // Enable real-price bridge -> fair value follows the fake pool price.
    rawPrice = baseline * 1.1;
    r = await post({ action: 'testnet-sync', enabled: true, chain: 'sepolia' });
    assert.equal(r.status, 200);
    assert.equal(r.body.testnetSync.enabled, true);
    assert.equal(r.body.testnetSync.chain, 'sepolia');
    assert.ok(Math.abs(r.body.testnetSync.indexPrice - 1.1) < 1e-9);
    assert.equal(r.body.state.realMarket.enabled, true);
    app.tickOnce();
    const snap = app.snapshot();
    assert.ok(Math.abs(snap.market.fair - 1.1) < 1e-9, `fair follows testnet sync (${snap.market.fair})`);

    // Simulated scenarios are locked while the bridge is active...
    r = await post({ action: 'scenario', name: 'pump', intensity: 1 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Real testnet feed is active/);
    // ...and a swap on the followed chain is pulled in immediately.
    r = await post({ action: 'testnet-swap', chain: 'sepolia', direction: 'sell', amount: '500' });
    assert.equal(r.status, 200);
    assert.ok(Math.abs(r.body.state.realMarket.price - 0.9) < 1e-9);
    app.tickOnce();
    assert.ok(Math.abs(app.snapshot().market.fair - 0.9) < 1e-9);

    // Disabling resumes normal simulated scenarios.
    r = await post({ action: 'testnet-sync', enabled: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.testnetSync.enabled, false);
    assert.equal(r.body.state.realMarket.enabled, false);
    r = await post({ action: 'scenario', name: 'pump', intensity: 1 });
    assert.equal(r.status, 200);

    const audit = await (await fetch(`${base}/api/audit?limit=20`)).json();
    const actions = audit.entries.map((e) => e.action);
    assert.ok(actions.includes('testnet.sync.enable'));
    assert.ok(actions.includes('testnet.sync.disable'));
  } finally {
    app.stop();
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test('api testnet: switching sync chain ignores a slower in-flight poll from the old chain', async () => {
  const baseline = { sepolia: 5e-7, bsc: 1e-8 };
  const calls = [];
  let holdSepolia = false;
  let releaseSepolia;
  let sepoliaStartedResolve;
  const sepoliaStarted = new Promise((resolve) => { sepoliaStartedResolve = resolve; });
  const fake = {
    descriptor(chain) {
      if (!baseline[chain]) return null;
      return { id: chain, name: chain, initialPriceNative: baseline[chain], pool: { address: '0x' + chain } };
    },
    deployments() {
      return { chains: {
        sepolia: { name: 'Sepolia', pool: { address: '0xsepolia' } },
        bsc: { name: 'BSC', pool: { address: '0xbsc' } },
      } };
    },
    async readChainLive(chain) {
      calls.push(chain);
      const rawPrice = chain === 'sepolia' ? baseline.sepolia * 1.25 : baseline.bsc * 0.8;
      if (chain === 'sepolia' && holdSepolia) {
        holdSepolia = false;
        sepoliaStartedResolve();
        await new Promise((resolve) => { releaseSepolia = resolve; });
      }
      return {
        reserveTokenUi: '10000', reserveNativeUi: String(rawPrice * 10000), priceNativePerToken: rawPrice,
        reserveToken: 10000, reserveNative: rawPrice * 10000, swaps: 0, updatedAt: new Date().toISOString(),
      };
    },
    normalizedPrice(chain, live) {
      return { price: live.priceNativePerToken / baseline[chain], rawPrice: live.priceNativePerToken, baselinePriceNative: baseline[chain] };
    },
    async swap({ direction }) {
      return {
        txHash: '0x' + '11'.repeat(32), explorer: 'https://example.test/tx/1',
        amountInUi: '0.001', amountInSymbol: direction === 'buy' ? 'ETH' : 'LLT',
        amountOutUi: '10', amountOutSymbol: direction === 'buy' ? 'LLT' : 'ETH',
      };
    },
    async getState() {
      return { ok: true, generatedAt: new Date().toISOString(), note: 'testnet only', chains: [], history: [], swapCount: 0 };
    },
  };
  const app = createApp({ autoStart: false, testnet: fake, seed: 12 });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (body) => {
    const res = await fetch(`${base}/api/control`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    let r = await post({ action: 'testnet-sync', enabled: true, chain: 'sepolia' });
    assert.equal(r.status, 200);
    assert.equal(r.body.testnetSync.chain, 'sepolia');
    assert.ok(Math.abs(r.body.testnetSync.indexPrice - 1.25) < 1e-9);

    // Start a sync read for Sepolia and hold it open.
    holdSepolia = true;
    const slowSwap = post({ action: 'testnet-swap', chain: 'sepolia', direction: 'buy', amount: '0.001' });
    await sepoliaStarted;
    // Switch to BSC while the Sepolia read is still in flight.
    const switchPromise = post({ action: 'testnet-sync', enabled: true, chain: 'bsc' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseSepolia();
    const switched = await switchPromise;
    assert.equal(switched.status, 200);
    assert.equal(switched.body.testnetSync.chain, 'bsc');
    assert.ok(Math.abs(switched.body.testnetSync.indexPrice - 0.8) < 1e-9,
      `index follows BSC, not stale Sepolia (${switched.body.testnetSync.indexPrice})`);
    assert.equal(switched.body.state.realMarket.enabled, true);
    assert.equal(switched.body.state.realMarket.chain, 'bsc');
    assert.ok(Math.abs(switched.body.state.realMarket.price - 0.8) < 1e-9);
    await slowSwap;
    // The stale Sepolia read must not have been applied to the BSC feed.
    assert.equal(app.snapshot().testnetSync.chain, 'bsc');
    assert.ok(Math.abs(app.snapshot().testnetSync.indexPrice - 0.8) < 1e-9);
    assert.ok(calls.includes('sepolia') && calls.includes('bsc'));
  } finally {
    app.stop();
    await new Promise((resolve) => app.server.close(resolve));
  }
});
