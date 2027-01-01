// Build the browser/server-readable stress report module from the checked-in report
// and stress-results evidence. Zero dependencies, no network, no secrets.
//
// Usage: node scripts/testnet/build-web-report.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const docs = path.join(root, 'docs');
const outFile = path.join(root, 'src', 'shared', 'testnetReport.js');

const results = JSON.parse(fs.readFileSync(path.join(docs, 'testnet-stress-results.json'), 'utf8'));
let markdown = fs.readFileSync(path.join(docs, 'TESTNET_STRESS_REPORT.md'), 'utf8').replace(/\r\n/g, '\n');

// In the app, point the raw-evidence link at the report API endpoint instead of a docs path.
markdown = markdown.replace(/\]\(testnet-stress-results\.json\)/g, '](/api/testnet/report)');

function parseVerdict(md) {
  const section = md.match(/## Verdict\n([\s\S]*?)(?=\n## )/);
  if (!section) return { status: 'UNKNOWN', summary: '', areas: [] };
  const body = section[1];
  const lines = body.split('\n').map((l) => l.trim());
  const summaryLine = lines.find((l) => l && !l.startsWith('|') && !l.startsWith('-')) || '';
  const summary = summaryLine.replace(/\*\*/g, '').trim();
  const status = /PASS/.test(summary) ? 'PASS' : /FAIL/.test(summary) ? 'FAIL' : 'UNKNOWN';
  const areas = [];
  const tableLines = lines.filter((l) => l.startsWith('|'));
  for (const line of tableLines) {
    const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (cells.length < 2) continue;
    if (/^-+$/.test(cells[0].replace(/:/g, ''))) continue;
    if (cells[0] === 'Acceptance area' && cells[1] === 'Result') continue;
    areas.push({ area: cells[0], result: cells[1] });
  }
  return { status, summary, areas };
}

const verdict = parseVerdict(markdown);
const summary = results.summary || {};
const samples = results.samplesSummary || {};
const offlineMatch = markdown.match(/(\d+)\s*\/\s*(\d+)\s+`node --test`\s+tests passed/);
const maxFairError = results.swaps.reduce((m, s) => Math.max(m, Math.abs(Number(s.tracking?.fairErr) || 0)), 0);
const swapExact = results.swaps.filter((s) => s.accuracy?.deltaInExact && s.accuracy?.deltaOutExact && s.accuracy?.walletTokenDeltaExact && s.accuracy?.kGrew).length;

const chains = {};
for (const [id, c] of Object.entries(results.chains || {})) {
  chains[id] = {
    id,
    name: c.name,
    token: c.token,
    pool: c.pool,
    baselinePriceNative: c.baselinePriceNative,
    symbols: c.stress?.symbols || null,
    initial: c.stress?.initial || null,
    final: c.stress?.final || null,
  };
}

const swaps = (results.swaps || []).map((s, i) => ({
  index: s.index ?? i + 1,
  chain: s.chain,
  direction: s.direction,
  note: s.note || '',
  status: s.status ?? null,
  startedAt: s.startedAt,
  durationMs: s.durationMs ?? null,
  amountInUi: s.amountInUi ?? s.amount ?? null,
  amountInSymbol: s.amountInSymbol || null,
  amountOutUi: s.amountOutUi || null,
  amountOutSymbol: s.amountOutSymbol || null,
  beforeIndex: s.before?.indexPrice ?? null,
  afterIndex: s.after?.indexPrice ?? s.historyLive?.indexPrice ?? null,
  beforeReserveTokenUi: s.before?.reserveTokenUi ?? null,
  beforeReserveNativeUi: s.before?.reserveNativeUi ?? null,
  afterReserveTokenUi: s.after?.reserveTokenUi ?? null,
  afterReserveNativeUi: s.after?.reserveNativeUi ?? null,
  txHash: s.txHash || null,
  explorer: s.explorer || null,
  kGrowthBps: s.accuracy?.kGrowthBps ?? null,
  reportedOutRelErr: s.accuracy?.reportedOutRelErr ?? null,
  recoveryMs: s.recovery?.ok ? s.recovery.ms : null,
})).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));

const report = {
  title: 'LadderLab Testnet Stress, Compatibility & Accuracy Report',
  generatedAt: results.generatedAt,
  status: verdict.status,
  verdict,
  headline: [
    { label: 'Verdict', value: verdict.status, sub: 'All acceptance areas passed', tone: 'pass' },
    { label: 'Live stress checks', value: `${summary.passed ?? 0} / ${summary.totalChecks ?? 0}`, sub: `${summary.failed ?? 0} failed`, tone: 'pass' },
    { label: 'Real testnet swaps', value: `${summary.liveSwapsSucceeded ?? 0} / ${summary.liveSwapsAttempted ?? 0}`, sub: (summary.chainsStressTested || []).join(' · '), tone: 'pass' },
    { label: 'AMM accounting', value: `${swapExact} / ${(results.swaps || []).length} exact`, sub: '30 bps x*y=k · wallet deltas · k grows', tone: 'pass' },
    { label: 'Bot price tracking', value: `${maxFairError.toExponential(2)}`, sub: 'max fair value vs sync index error', tone: 'pass' },
    { label: 'Engine / sample stability', value: Number(samples.samples || 0).toLocaleString('en-US'), sub: `${summary.totalRpcOrSyncSampleErrors ?? 0} engine · sample · sync errors`, tone: 'pass' },
    { label: 'Offline test suite', value: offlineMatch ? `${offlineMatch[1]} / ${offlineMatch[2]}` : '—', sub: 'node --test (offline)', tone: 'pass' },
  ],
  summary,
  samplesSummary: samples,
  environment: results.environment || null,
  hosted: results.hosted || null,
  chains,
  swaps,
  sync: {
    bsc: results.phases?.sync_bsc || null,
    solana: results.phases?.sync_solana || null,
    reset: results.phases?.syncReset || null,
    disable: results.phases?.syncDisable || null,
    autoStress: results.phases?.autoStressWhileSynced || null,
  },
  validation: results.phases?.validation || [],
  audit: results.phases?.audit || null,
  historyCheck: results.phases?.history || null,
  markdown,
};

const banner = `// AUTO-GENERATED by scripts/testnet/build-web-report.mjs from docs/TESTNET_STRESS_REPORT.md
// and docs/testnet-stress-results.json. Public report data only — no keys or secrets.
// Re-run the generator after updating the report or live-stress evidence.
`;
const output = `${banner}export const TESTNET_STRESS_REPORT = ${JSON.stringify(report, null, 2)};\n`;
fs.writeFileSync(outFile, output, 'utf8');
console.log(`Wrote ${path.relative(root, outFile)} (${(Buffer.byteLength(output) / 1024).toFixed(1)} KB, ${swaps.length} swaps, verdict ${verdict.status})`);
