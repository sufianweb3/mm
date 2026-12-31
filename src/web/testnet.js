// Testnet market-conditions panel: real Sepolia / BSC testnet / Solana devnet pool swaps.
// This is a separate, opt-in view; existing simulation views are untouched.
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https:\/\//.test(String(u || '')) ? String(u) : '#');

let api = null;
let tn = null;                 // last /api/testnet payload
let lastState = null;          // last SSE state snapshot
let loading = false;
let pollTimer = null;
let active = false;
let busySwap = false;
let selectedChain = 'sepolia';
let dirByChain = {};
let lastSyncKey = '';

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');
const fmtSig = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1) return n.toPrecision(4);
  return n.toPrecision(4);
};
const fmtUnits = (v, d = 4) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1000) return fmtNum(n, 2);
  return fmtNum(n, d);
};
const fmtAmount = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '0';
  let d;
  if (n >= 100) d = 2;
  else if (n >= 1) d = 4;
  else if (n >= 0.01) d = 5;
  else if (n >= 0.0001) d = 6;
  else d = 9;
  const s = n.toFixed(Math.min(12, d));
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
};
const shortHash = (h, head = 10, tail = 6) => {
  const s = String(h || '');
  if (s.length <= head + tail + 1) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
};
const clock = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-US', { hour12: false });
};
const signedPct = (v, d = 2) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${n.toFixed(d)}%`;
};
const signClass = (v) => (Number(v) > 0.0000001 ? 'pos' : Number(v) < -0.0000001 ? 'neg' : 'flat');
const badge = (id, text, tone) => {
  const el = $(id);
  if (!el) return;
  if (el.textContent !== text) el.textContent = text;
  const cls = `mini-badge ${tone}`;
  if (el.className !== cls) el.className = cls;
};
const chip = (id, text, tone) => {
  const el = $(id);
  if (!el) return;
  if (el.textContent !== text) el.textContent = text;
  const cls = `kpi-chip ${tone}`;
  if (el.className !== cls) el.className = cls;
};

function toast(message, type = 'ok') {
  if (api && api.showToast) api.showToast(message, type);
}

// ------------------------------------------------------------------ Sync bridge (from SSE state)

function renderSync(state) {
  lastState = state || lastState;
  const sync = (lastState && lastState.testnetSync) || { enabled: false };
  const enabled = !!sync.enabled;
  badge('tnSyncBadge', enabled ? 'FOLLOWING' : 'OFF', enabled ? 'ok' : 'off');
  chip('tnSyncChip', enabled ? `BOT FEED · ${String(sync.chain || '').toUpperCase()}` : 'BOT FEED — OFF', enabled ? 'ok' : 'amber');

  const sel = $('tnSyncChain');
  if (sel) {
    if (enabled && sync.chain) {
      selectedChain = sync.chain;
      if (sel.value !== sync.chain) sel.value = sync.chain;
    } else if (document.activeElement !== sel && sel.value) {
      selectedChain = sel.value;
    }
  }
  const btn = $('tnSyncToggle');
  if (btn) {
    const followingThis = enabled && sync.chain === selectedChain;
    const label = followingThis ? 'Stop following' : enabled ? 'Switch bot to this pool' : 'Follow this pool';
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.toggle('btn-primary', !followingThis);
    btn.classList.toggle('btn-soft', followingThis);
  }

  const readout = $('tnSyncReadout');
  const kv = $('tnSyncKv');
  const chainName = (tn?.chains || []).find((c) => c.id === sync.chain)?.name || sync.chain || '';
  if (readout) {
    if (!enabled) {
      readout.innerHTML = 'Bridge off — the bot follows the simulated market. Enable it to make fair value track a real testnet pool.';
    } else if (sync.lastError) {
      readout.innerHTML = `<span class="neg">Following ${esc(chainName)} · last poll failed: ${esc(sync.lastError)}</span>`;
    } else {
      const idx = Number(sync.indexPrice);
      const pct = (idx - 1) * 100;
      readout.innerHTML = `Bot fair value follows <b>${esc(chainName)}</b> · index <b class="${signClass(pct)}">${Number.isFinite(idx) ? idx.toFixed(4) : '—'}</b> (${signedPct(pct)}) · last poll ${esc(clock(sync.lastPollAt ? new Date(sync.lastPollAt).toISOString() : sync.updatedAt))}`;
    }
  }
  if (kv) {
    const rows = [];
    if (enabled) {
      const idx = Number(sync.indexPrice);
      rows.push(['Active pool', esc(chainName || '—')]);
      rows.push(['Normalized index', `<b class="${signClass((idx - 1) * 100)}">${Number.isFinite(idx) ? idx.toFixed(4) : '—'}</b>`]);
      rows.push(['Raw pool price', sync.priceNativePerToken ? `${esc(fmtSig(sync.priceNativePerToken))} native / LLT` : '—']);
      rows.push(['Initial pool price', sync.baselinePriceNative ? `${esc(fmtSig(sync.baselinePriceNative))} native / LLT` : '—']);
      rows.push(['Polls', String(sync.polls ?? 0)]);
      const rm = lastState && lastState.realMarket;
      if (rm && rm.enabled) {
        rows.push(['Bot fair value', `${fmtNum(rm.price, 4)} · source ${esc(rm.source || rm.chain || '')}`]);
      }
    } else {
      rows.push(['Status', 'Simulated market running · scenario buttons enabled']);
    }
    kv.innerHTML = rows.map(([k, v]) => `<div class="kv-row"><span>${esc(k)}</span><b>${v}</b></div>`).join('');
  }
}

// ------------------------------------------------------------------ Chain cards

function impactPct(direction, live, amount) {
  if (!live || !(amount > 0)) return null;
  const rt = Number(live.reserveToken);
  const rn = Number(live.reserveNative);
  if (!(rt > 0) || !(rn > 0)) return null;
  const fee = 0.997;
  if (direction === 'buy') {
    const out = (amount * fee * rt) / (rn + amount * fee);
    const newPrice = (rn + amount) / (rt - out);
    return (newPrice / (rn / rt) - 1) * 100;
  }
  const out = (amount * fee * rn) / (rt + amount * fee);
  const newPrice = (rn - out) / (rt + amount);
  return (newPrice / (rn / rt) - 1) * 100;
}

function updateImpactHint(chainId) {
  const card = document.querySelector(`[data-tn-chain="${CSS.escape(chainId)}"]`);
  if (!card || !tn) return;
  const chain = (tn.chains || []).find((c) => c.id === chainId);
  const hint = card.querySelector('[data-tn-impact]');
  if (!chain || !hint) return;
  const dir = card.querySelector('[data-tn-dir]')?.value || 'buy';
  const raw = card.querySelector('[data-tn-amount]')?.value || '';
  const amount = Number(raw);
  const pct = Number.isFinite(amount) && raw !== '' ? impactPct(dir, chain.live, amount) : null;
  if (pct === null) {
    hint.textContent = 'Enter an amount to preview price impact and output.';
    hint.className = 'tn-impact';
    return;
  }
  const live = chain.live;
  const fee = 0.997;
  let out = 0;
  if (dir === 'buy') out = (amount * fee * Number(live.reserveToken)) / (Number(live.reserveNative) + amount * fee);
  else out = (amount * fee * Number(live.reserveNative)) / (Number(live.reserveToken) + amount * fee);
  const outSym = dir === 'buy' ? 'LLT' : chain.nativeSymbol;
  hint.className = `tn-impact ${pct >= 0 ? 'pos' : 'neg'}`;
  hint.innerHTML = `≈ <b>${pct >= 0 ? 'Pump' : 'Dump'} ${Math.abs(pct).toFixed(2)}%</b> pool price · receive ≈ <b>${esc(fmtAmount(out))} ${esc(outSym)}</b> (before fees/gas)`;
}

function chainCard(chain) {
  const live = chain.live;
  const syncOn = !!(lastState && lastState.testnetSync && lastState.testnetSync.enabled && lastState.testnetSync.chain === chain.id);
  const dir = dirByChain[chain.id] || 'buy';
  const sym = chain.nativeSymbol;
  if (!live) {
    return `<article class="card tn-chain-card" data-tn-chain="${esc(chain.id)}">
      <div class="card-head">
        <div><h2>${esc(chain.name)}</h2><p class="card-desc">Pool ${esc(shortHash(chain.pool.address, 12, 8))} · ${esc(chain.pool.type || '')}</p></div>
        <span class="mini-badge danger">RPC ERROR</span>
      </div>
      <p class="tn-error">${esc(chain.liveError || 'Could not read the pool right now.')}</p>
      <div class="form-actions"><button type="button" class="btn btn-soft btn-small" data-tn-refresh>Retry</button></div>
    </article>`;
  }
  const idx = Number(live.indexPrice);
  const idxPct = Number.isFinite(idx) ? (idx - 1) * 100 : null;
  const buyChips = [0.01, 0.03, 0.08].map((f) => ({ f, amount: fmtAmount(Number(live.reserveNative) * f) }));
  const sellChips = [0.02, 0.05, 0.10].map((f) => ({ f, amount: fmtAmount(Number(live.reserveToken) * f) }));
  const dirLabel = dir === 'buy' ? `Spend ${sym} → buy LLT` : 'Sell LLT → receive ' + sym;
  const human = (s) => String(s).replace(/([A-Z])/g, ' $1').toLowerCase().trim();
  const txLinks = Object.entries(chain.txs || {}).slice(0, 4).map(([name, url]) =>
    `<a class="tn-tx-link" href="${esc(safeUrl(url))}" target="_blank" rel="noopener" title="${esc(name)}">${esc(human(name))}</a>`).join('');
  return `<article class="card tn-chain-card${syncOn ? ' is-synced' : ''}" data-tn-chain="${esc(chain.id)}">
    <div class="card-head">
      <div>
        <h2>${esc(chain.name)} ${syncOn ? '<span class="mini-badge ok">BOT FEED</span>' : ''}</h2>
        <p class="card-desc">${esc(chain.pool.type || 'Constant-product pool')} · fee ${(Number(chain.pool.feeBps) / 100).toFixed(2)}% · chain ${esc(chain.chainId)}</p>
      </div>
      <span class="mini-badge ${chain.signerAvailable ? 'ok' : 'off'}" title="${chain.signerAvailable ? 'Real swaps can be signed by this server' : 'No testnet signer on this server; panel is read-only'}">${chain.signerAvailable ? 'LIVE SWAPS' : 'READ-ONLY'}</span>
    </div>

    <div class="tn-price-row">
      <div class="tn-price-main">
        <span class="tn-price-label">Pool price</span>
        <b class="tn-price">${esc(fmtSig(live.priceNativePerToken))} <small>${esc(sym)} / LLT</small></b>
      </div>
      <div class="tn-index ${signClass(idxPct)}">
        <span class="tn-price-label">Index vs initial</span>
        <b>${Number.isFinite(idx) ? idx.toFixed(4) : '—'} <small>${idxPct === null ? '' : `(${signedPct(idxPct)})`}</small></b>
      </div>
    </div>

    <div class="tn-reserves">
      <div><span>LLT reserve</span><b>${esc(fmtUnits(live.reserveTokenUi, 2))}</b></div>
      <div><span>${esc(sym)} reserve</span><b>${esc(fmtUnits(live.reserveNativeUi, 5))}</b></div>
      <div><span>Pool swaps</span><b>${live.swaps === null || live.swaps === undefined ? '—' : esc(String(live.swaps))}</b></div>
      <div><span>Wallet ${esc(sym)}</span><b>${esc(fmtUnits(live.mainNativeUi ?? live.mainNative, 5))}</b></div>
    </div>

    <div class="tn-addr-grid">
      <a href="${esc(safeUrl(chain.token.explorer))}" target="_blank" rel="noopener"><span>Token LLT</span><code>${esc(shortHash(chain.token.address, 10, 6))}</code></a>
      <a href="${esc(safeUrl(chain.pool.explorer))}" target="_blank" rel="noopener"><span>Pool</span><code>${esc(shortHash(chain.pool.address, 10, 6))}</code></a>
    </div>
    ${txLinks ? `<div class="tn-tx-links"><span>Setup txs</span>${txLinks}</div>` : ''}

    <form class="tn-swap-form" data-tn-form novalidate>
      <div class="tn-swap-controls">
        <label class="tn-field">Direction
          <select data-tn-dir aria-label="Swap direction on ${esc(chain.name)}">
            <option value="buy"${dir === 'buy' ? ' selected' : ''}>Buy LLT · spend ${esc(sym)}</option>
            <option value="sell"${dir === 'sell' ? ' selected' : ''}>Sell LLT · receive ${esc(sym)}</option>
          </select>
        </label>
        <label class="tn-field tn-amount-field">Amount (${esc(dir === 'buy' ? sym : 'LLT')})
          <input type="text" inputmode="decimal" data-tn-amount placeholder="${esc(dir === 'buy' ? chain.suggests.buyNative : chain.suggests.sellToken)}" value="" aria-label="Swap amount" spellcheck="false">
        </label>
        <button type="submit" class="btn btn-primary btn-small" data-tn-swap-btn${chain.signerAvailable ? '' : ' disabled'}>${dir === 'buy' ? 'Buy LLT' : 'Sell LLT'}</button>
      </div>
      <div class="tn-chips" data-tn-chips>
        ${(dir === 'buy' ? buyChips : sellChips).map((c) => `<button type="button" class="cmd-chip" data-tn-chip="${esc(c.amount)}">${dir === 'buy' ? `Spend ${esc(sym)}` : 'Sell LLT'} ${(c.f * 100).toFixed(0)}% of reserve · ${esc(c.amount)}</button>`).join('')}
      </div>
      <div class="tn-impact" data-tn-impact>Enter an amount to preview price impact and output.</div>
      ${chain.signerAvailable ? '' : '<p class="form-hint">No testnet signer on this server. The panel stays read-only until a git-ignored <code>.testnet/wallets.json</code> or testnet env key is available.</p>'}
    </form>
  </article>`;
}

function renderChains() {
  const grid = $('tnChainGrid');
  if (!grid || !tn) return;
  grid.innerHTML = (tn.chains || []).map(chainCard).join('') || '<p class="card-desc">No testnet deployments recorded.</p>';
  for (const c of tn.chains || []) updateImpactHint(c.id);
}

function renderHistory() {
  const list = $('tnHistory');
  const count = $('tnHistoryCount');
  if (!list) return;
  const items = (tn && tn.history) || [];
  if (count) count.textContent = `${items.length} swap${items.length === 1 ? '' : 's'}`;
  if (!items.length) {
    list.innerHTML = '<p class="tn-empty">No testnet swaps yet this session. Use a card above to send a real swap.</p>';
    return;
  }
  list.innerHTML = items.map((h) => `<div class="tn-history-row">
    <span class="tn-hist-dir ${h.direction === 'buy' ? 'pos' : 'neg'}">${h.direction === 'buy' ? 'BUY' : 'SELL'}</span>
    <div class="tn-hist-main">
      <b>${esc(h.amountIn)} ${esc(h.amountInSymbol)} → ${esc(h.amountOut)} ${esc(h.amountOutSymbol)}</b>
      <small>${esc(h.chain)} · ${esc(clock(h.at))}${h.live ? ` · pool ${esc(fmtSig(h.live.priceNativePerToken))} ${esc((h.live.indexPrice ? `${(h.live.indexPrice).toFixed(4)}x` : ''))}` : ''}</small>
    </div>
    <a class="tn-hist-link" href="${esc(safeUrl(h.explorer))}" target="_blank" rel="noopener" title="${esc(h.txHash)}">${esc(shortHash(h.txHash, 8, 6))} ↗</a>
  </div>`).join('');
}

function renderDeployments() {
  const el = $('tnDeployments');
  if (!el || !tn) return;
  el.innerHTML = (tn.chains || []).map((c) => `<div class="tn-deploy-row">
    <div class="tn-deploy-head"><b>${esc(c.short || c.name)}</b><span class="muted-tag">${esc(c.token.symbol)} · ${esc(c.nativeSymbol)}</span></div>
    <div class="kv-list compact">
      <div class="kv-row"><span>Token</span><b><a href="${esc(safeUrl(c.token.explorer))}" target="_blank" rel="noopener"><code>${esc(shortHash(c.token.address, 10, 6))}</code> ↗</a></b></div>
      <div class="kv-row"><span>Pool</span><b><a href="${esc(safeUrl(c.pool.explorer))}" target="_blank" rel="noopener"><code>${esc(shortHash(c.pool.address, 10, 6))}</code> ↗</a></b></div>
      <div class="kv-row"><span>Deployed</span><b>${esc(c.deployedAt ? c.deployedAt.slice(0, 10) : '—')}</b></div>
    </div>
  </div>`).join('');
  const note = $('tnNote');
  if (note && tn.note) note.textContent = tn.note;
}

async function refreshTestnet() {
  if (loading) return;
  loading = true;
  const btn = $('tnRefreshBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Refreshing…'; }
  try {
    const res = await fetch('/api/testnet', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data || data.ok === false) throw new Error((data && data.error) || `HTTP ${res.status}`);
    tn = data;
    renderChains();
    renderHistory();
    renderDeployments();
    renderSync(lastState);
  } catch (err) {
    toast(`Testnet refresh failed: ${err && err.message ? err.message : 'network error'}`, 'error');
  } finally {
    loading = false;
    if (btn) { btn.disabled = false; btn.textContent = 'Refresh pools'; }
  }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (active && !document.hidden) refreshTestnet();
  }, 7000);
}

async function runSwap(card, chainId) {
  if (busySwap || !api || !api.sendControl) return;
  const chain = (tn.chains || []).find((c) => c.id === chainId);
  if (!chain) return;
  const dirEl = card.querySelector('[data-tn-dir]');
  const amountEl = card.querySelector('[data-tn-amount]');
  const direction = dirEl?.value === 'sell' ? 'sell' : 'buy';
  const amount = String(amountEl?.value || '').trim();
  if (!amount) { toast('Enter a swap amount first (or tap a quick-size chip).', 'error'); return; }
  if (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0) { toast('Enter a positive decimal amount.', 'error'); return; }
  const btn = card.querySelector('[data-tn-swap-btn]');
  busySwap = true;
  if (btn) { btn.disabled = true; btn.textContent = 'Sending tx…'; }
  const cardEl = card;
  cardEl.classList.add('is-busy');
  try {
    const res = await api.sendControl({ action: 'testnet-swap', chain: chainId, direction, amount });
    if (res && res.swap) {
      const s = res.swap;
      toast(`Real ${chain.name} ${direction} confirmed on-chain: ${s.amountIn} ${s.amountInSymbol} → ${s.amountOut} ${s.amountOutSymbol} · tx ${shortHash(s.txHash, 10, 6)}`, 'ok');
      if (amountEl) amountEl.value = '';
    }
    await refreshTestnet();
  } finally {
    busySwap = false;
    const fresh = document.querySelector(`[data-tn-chain="${CSS.escape(chainId)}"] [data-tn-swap-btn]`);
    if (fresh) { fresh.disabled = !chain.signerAvailable; fresh.textContent = direction === 'buy' ? 'Buy LLT' : 'Sell LLT'; }
  }
}

// ------------------------------------------------------------------ Events

function bindEvents() {
  const refreshBtn = $('tnRefreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => refreshTestnet());

  const sel = $('tnSyncChain');
  if (sel) sel.addEventListener('change', () => {
    selectedChain = sel.value;
    renderSync(lastState);
    refreshTestnet();
  });

  const toggle = $('tnSyncToggle');
  if (toggle) toggle.addEventListener('click', async () => {
    if (!api || !api.sendControl) return;
    const sync = (lastState && lastState.testnetSync) || { enabled: false };
    const followingThis = sync.enabled && sync.chain === selectedChain;
    toggle.disabled = true;
    try {
      if (followingThis) {
        const res = await api.sendControl({ action: 'testnet-sync', enabled: false });
        if (res) toast('Bot feed disabled — simulated fair value resumed.', 'ok');
      } else {
        const res = await api.sendControl({ action: 'testnet-sync', enabled: true, chain: selectedChain });
        if (res && res.testnetSync) {
          toast(`Bot now follows the real ${selectedChain} pool price (index ${Number(res.testnetSync.indexPrice).toFixed(4)}).`, 'ok');
        }
      }
    } finally {
      toggle.disabled = false;
      renderSync(lastState);
    }
  });

  const grid = $('tnChainGrid');
  if (grid) {
    grid.addEventListener('change', (e) => {
      const card = e.target.closest('[data-tn-chain]');
      if (!card) return;
      const chainId = card.dataset.tnChain;
      if (e.target.matches('[data-tn-dir]')) {
        const dir = e.target.value === 'sell' ? 'sell' : 'buy';
        dirByChain[chainId] = dir;
        // Keep the amount empty when switching direction and re-render chips/labels.
        renderChains();
        const fresh = document.querySelector(`[data-tn-chain="${CSS.escape(chainId)}"] [data-tn-amount]`);
        if (fresh) fresh.focus();
      }
    });
    grid.addEventListener('input', (e) => {
      const card = e.target.closest('[data-tn-chain]');
      if (card && e.target.matches('[data-tn-amount]')) updateImpactHint(card.dataset.tnChain);
    });
    grid.addEventListener('click', (e) => {
      const card = e.target.closest('[data-tn-chain]');
      if (!card) return;
      const chainId = card.dataset.tnChain;
      if (e.target.closest('[data-tn-refresh]')) { refreshTestnet(); return; }
      const chipBtn = e.target.closest('[data-tn-chip]');
      if (chipBtn) {
        const input = card.querySelector('[data-tn-amount]');
        if (input) { input.value = chipBtn.dataset.tnChip; updateImpactHint(chainId); }
        return;
      }
      const swapBtn = e.target.closest('[data-tn-swap-btn]');
      if (swapBtn) {
        e.preventDefault();
        runSwap(card, chainId);
      }
    });
    grid.addEventListener('submit', (e) => {
      const form = e.target.closest('[data-tn-form]');
      if (!form) return;
      e.preventDefault();
      const card = form.closest('[data-tn-chain]');
      if (card) runSwap(card, card.dataset.tnChain);
    });
  }

  document.addEventListener('ladderlab:view', (e) => {
    const view = e.detail && e.detail.view;
    active = view === 'testnet';
    if (active) {
      refreshTestnet();
      startPolling();
    }
  });
}

export function initTestnet(apiHandlers) {
  api = apiHandlers || {};
  bindEvents();
  startPolling();
}

export function renderTestnet(state) {
  renderSync(state);
  const sync = (state && state.testnetSync) || { enabled: false };
  const key = `${sync.enabled ? 1 : 0}:${sync.chain || ''}`;
  if (key !== lastSyncKey) {
    lastSyncKey = key;
    if (tn) renderChains();
  }
}

export function isTestnetViewActive() {
  return active;
}
