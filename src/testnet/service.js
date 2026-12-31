// Real-testnet market-conditions service for the Testnet panel.
// EVM: MiniPool swaps on Ethereum Sepolia / BNB Smart Chain Testnet. Solana: SPL vault swaps on devnet.
// All transactions are real testnet transactions. No mainnet endpoints, no secrets in responses.
import {
  EVM_CHAINS, sendTransaction, waitForReceipt, loadEvmSigner,
  callContract, decodeUint, encodeCall, encodeAddress, encodeUint,
  parseUnits, formatUnits, evmBalance,
} from './evm.js';
import {
  readSolanaPool, executeSolanaSwap,
  loadSolanaSigners, parseSolAmount, parseTokenAmount, TOKEN_DECIMALS, TOKEN_MULTIPLIER,
} from './solana.js';
import { DEPLOYMENTS } from './deployments.js';

const FEE_BPS = 30;
const CHAIN_ORDER = ['sepolia', 'bsc', 'solana'];
const SUGGEST = {
  sepolia: { buyNative: '0.001', sellToken: '1500' },
  bsc: { buyNative: '0.00002', sellToken: '1500' },
  solana: { buyNative: '0.002', sellToken: '1500' },
};
const LIVE_TTL_MS = 2500;

function loadDeployments() {
  // Embedded module (kept in sync with deployments.json by the deploy scripts) so hosted bundles work.
  return DEPLOYMENTS;
}

function ammOut(reserveIn, reserveOut, amountIn) {
  const inWithFee = amountIn * BigInt(10000 - FEE_BPS);
  return (inWithFee * reserveOut) / (reserveIn * 10000n + inWithFee);
}

function explorerLink(base, kind, hash) {
  if (!base || !hash) return null;
  if (base.includes('explorer.solana.com')) return `https://explorer.solana.com/${kind}/${hash}?cluster=devnet`;
  return `${base.replace(/\/$/, '')}/${kind}/${hash}`;
}

export class TestnetService {
  constructor({ audit = null } = {}) {
    this.audit = audit;
    this.history = [];
    this.seq = 0;
    this.liveCache = new Map();
  }

  deployments() {
    return loadDeployments();
  }

  descriptor(chainId) {
    const d = this.deployments().chains?.[chainId];
    if (!d) return null;
    const isSolana = chainId === 'solana';
    const tokenAddress = d.token?.address || null;
    const poolAddress = d.pool?.address || d.pool?.vault || null;
    const explorerBase = d.explorer || '';
    const txLinks = {};
    for (const [name, hash] of Object.entries(d.txs || {})) {
      if (name === 'explorer' || typeof hash !== 'string') continue;
      txLinks[name] = explorerLink(explorerBase, 'tx', hash);
    }
    let signerAvailable = false;
    try {
      signerAvailable = isSolana ? !!loadSolanaSigners() : !!loadEvmSigner(chainId);
    } catch { signerAvailable = false; }
    return {
      id: chainId,
      name: d.name,
      short: d.short,
      chainId: d.chainId,
      nativeSymbol: d.nativeSymbol,
      explorer: explorerBase,
      token: {
        address: tokenAddress, symbol: d.token?.symbol || 'LLT', name: d.token?.name || 'LadderLab Test Token',
        decimals: d.token?.decimals ?? (isSolana ? TOKEN_DECIMALS : 18), totalSupply: d.token?.totalSupply || '10000000',
        explorer: tokenAddress ? explorerLink(explorerBase, 'address', tokenAddress) : null,
      },
      pool: {
        address: poolAddress, type: d.pool?.type || 'MiniPool x*y=k', feeBps: d.pool?.feeBps ?? FEE_BPS,
        explorer: poolAddress ? explorerLink(explorerBase, 'address', poolAddress) : null,
      },
      txs: txLinks,
      deployedAt: d.deployedAt || null,
      deployer: d.deployer || null,
      initialPriceNative: d.pool?.initialPriceNative ?? null,
      suggests: SUGGEST[chainId] || { buyNative: '0.001', sellToken: '1000' },
      signerAvailable,
      supportsSwaps: true,
    };
  }

  async readEvmLive(chainId) {
    const dep = this.deployments().chains?.[chainId];
    if (!dep?.pool?.address) throw new Error(`No ${chainId} deployment`);
    const pool = dep.pool.address;
    const token = dep.token.address;
    const [reservesHex, tokenHex, nativeBal] = await Promise.all([
      callContract(chainId, pool, encodeCall('getReserves()')),
      callContract(chainId, token, encodeCall('balanceOf(address)', [encodeAddress(dep.deployer)])),
      evmBalance(chainId, dep.deployer),
    ]);
    const reserveToken = decodeUint(reservesHex, 0);
    const reserveNative = decodeUint(reservesHex, 1);
    const swaps = decodeUint(reservesHex, 2);
    const priceNativePerToken = reserveToken > 0n ? Number(reserveNative) / Number(reserveToken) : 0;
    return {
      reserveTokenRaw: reserveToken.toString(),
      reserveNativeRaw: reserveNative.toString(),
      reserveToken: Number(formatUnits(reserveToken, 18)),
      reserveNative: Number(formatUnits(reserveNative, 18)),
      reserveTokenUi: formatUnits(reserveToken, 18),
      reserveNativeUi: formatUnits(reserveNative, 18),
      priceNativePerToken,
      swaps: Number(swaps),
      mainNative: nativeBal,
      mainNativeUi: String(nativeBal),
      mainTokenRaw: decodeUint(tokenHex, 0).toString(),
      mainTokenUi: formatUnits(decodeUint(tokenHex, 0), 18),
      updatedAt: new Date().toISOString(),
    };
  }

  async readSolanaLive() {
    const raw = await readSolanaPool();
    return {
      ...raw,
      reserveToken: Number(raw.reserveTokenUi),
      reserveNative: Number(raw.reserveNative),
      reserveTokenUi: raw.reserveTokenUi,
      reserveNativeUi: raw.reserveNative,
      priceNativePerToken: raw.priceNativePerToken,
      swaps: null,
      mainNativeUi: raw.mainNative,
      updatedAt: raw.updatedAt,
    };
  }

  async readChainLive(chainId, { force = false } = {}) {
    if (!CHAIN_ORDER.includes(chainId)) throw new Error(`Unknown testnet chain: ${chainId}`);
    const cached = this.liveCache.get(chainId);
    if (!force && cached && Date.now() - cached.at < LIVE_TTL_MS) return cached.value;
    const value = chainId === 'solana' ? await this.readSolanaLive() : await this.readEvmLive(chainId);
    this.liveCache.set(chainId, { at: Date.now(), value });
    return value;
  }

  /** Normalized index price: pool price / initial deployment pool price (starts at 1.0000). */
  normalizedPrice(chainId, live) {
    const dep = this.deployments().chains?.[chainId];
    const baseline = Number(dep?.pool?.initialPriceNative);
    if (!(baseline > 0) || !(live.priceNativePerToken > 0)) throw new Error('Missing pool baseline price');
    return {
      price: live.priceNativePerToken / baseline,
      rawPrice: live.priceNativePerToken,
      baselinePriceNative: baseline,
    };
  }

  async swap({ chain, direction, amount, actor = 'operator' }) {
    if (!CHAIN_ORDER.includes(chain)) throw new Error('Unknown chain (use sepolia, bsc or solana)');
    if (direction !== 'buy' && direction !== 'sell') throw new Error('direction must be "buy" or "sell"');
    const amountText = String(amount ?? '').trim();
    if (!amountText) throw new Error('amount is required');
    let before = null;
    try { before = await this.readChainLive(chain); } catch { /* pre-swap snapshot is best-effort */ }
    const result = chain === 'solana'
      ? await this.swapSolana(direction, amountText)
      : await this.swapEvm(chain, direction, amountText);
    this.liveCache.delete(chain);
    let live;
    let error = null;
    const reflected = (cur) => {
      if (!cur || !before) return true;
      if (chain === 'solana') {
        return cur.reserveTokenRaw !== before.reserveTokenRaw || cur.reserveNativeRaw !== before.reserveNativeRaw;
      }
      return cur.swaps !== before.swaps;
    };
    // Some public testnet RPCs lag a few seconds behind the receipt; poll until reserves move.
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        live = await this.readChainLive(chain, { force: true });
        error = null;
        if (reflected(live)) break;
      } catch (err) {
        error = err.message;
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
    if (live) {
      try {
        const normalized = this.normalizedPrice(chain, live);
        live = { ...live, indexPrice: normalized.price };
      } catch { /* leave indexPrice unset */ }
      this.liveCache.set(chain, { at: Date.now(), value: live });
    }
    const entry = {
      id: ++this.seq,
      chain,
      direction,
      amountIn: result.amountInUi,
      amountInSymbol: result.amountInSymbol,
      amountOut: result.amountOutUi,
      amountOutSymbol: result.amountOutSymbol,
      txHash: result.txHash,
      explorer: result.explorer,
      at: new Date().toISOString(),
      live: live || null,
    };
    this.history.unshift(entry);
    if (this.history.length > 60) this.history.length = 60;
    this.audit?.add?.({
      actor,
      action: 'testnet.swap',
      target: `${chain}:${direction}`,
      after: {
        chain, direction, amountIn: entry.amountIn, amountOut: entry.amountOut,
        txHash: entry.txHash, reserves: live ? { reserveToken: live.reserveTokenUi, reserveNative: live.reserveNativeUi } : null,
      },
      detail: `Real ${chain} testnet ${direction} swap executed (${entry.amountIn} ${entry.amountInSymbol} → ${entry.amountOut} ${entry.amountOutSymbol})`,
    });
    return { ...entry, liveError: live ? null : error };
  }

  async swapEvm(chainId, direction, amountText) {
    const dep = this.deployments().chains?.[chainId];
    const chain = EVM_CHAINS[chainId];
    if (!dep?.pool?.address) throw new Error(`No ${chainId} deployment`);
    const signer = loadEvmSigner(chainId);
    if (!signer) throw new Error(`No ${chain.name} signer on this server (testnet swaps need local .testnet/wallets.json or TESTNET_EVM_PRIVATE_KEY)`);
    const live = await this.readEvmLive(chainId);
    const reserveToken = BigInt(live.reserveTokenRaw);
    const reserveNative = BigInt(live.reserveNativeRaw);
    if (reserveToken <= 0n || reserveNative <= 0n) throw new Error('Pool has no reserves');
    const gasOpts = chainId === 'bsc' ? { gasPrice: 100000000n } : {};

    if (direction === 'buy') {
      const amountIn = parseUnits(amountText, 18);
      if (amountIn <= 0n) throw new Error('Amount must be positive');
      if (amountIn > reserveNative) throw new Error('Amount exceeds pool native reserve');
      const out = ammOut(reserveNative, reserveToken, amountIn);
      if (out <= 0n || out >= reserveToken) throw new Error('Swap output out of range');
      const minOut = (out * 95n) / 100n;
      const data = encodeCall('swapNativeForToken(uint256)', [encodeUint(minOut)]);
      const sent = await sendTransaction(chainId, signer, { ...gasOpts, to: dep.pool.address, data, value: amountIn });
      const receipt = await waitForReceipt(chainId, sent.hash, { timeoutMs: 120000, intervalMs: 1200 });
      if (receipt.status !== '0x1') throw new Error(`Swap reverted (${sent.hash})`);
      return {
        txHash: sent.hash,
        explorer: `${chain.explorer}/tx/${sent.hash}`,
        amountInUi: amountText,
        amountInSymbol: chain.nativeSymbol,
        amountOutUi: formatUnits(out, 18),
        amountOutSymbol: dep.token.symbol,
        expectedRaw: out.toString(),
      };
    }

    const amountIn = parseUnits(amountText, 18);
    if (amountIn <= 0n) throw new Error('Amount must be positive');
    if (amountIn > reserveToken) throw new Error('Amount exceeds pool token reserve');
    // Ensure allowance is enough (deployment approved max, but be defensive).
    const allowanceHex = await callContract(chainId, dep.token.address, encodeCall('allowance(address,address)', [encodeAddress(signer.address), encodeAddress(dep.pool.address)]));
    const allowance = decodeUint(allowanceHex, 0);
    if (allowance < amountIn) {
      const approveData = encodeCall('approve(address,uint256)', [encodeAddress(dep.pool.address), 'f'.repeat(64)]);
      const sentApprove = await sendTransaction(chainId, signer, { ...gasOpts, to: dep.token.address, data: approveData });
      const approveReceipt = await waitForReceipt(chainId, sentApprove.hash, { timeoutMs: 120000, intervalMs: 1200 });
      if (approveReceipt.status !== '0x1') throw new Error(`Approve reverted (${sentApprove.hash})`);
    }
    const out = ammOut(reserveToken, reserveNative, amountIn);
    if (out <= 0n || out >= reserveNative) throw new Error('Swap output out of range');
    const minOut = (out * 95n) / 100n;
    const data = encodeCall('swapTokenForNative(uint256,uint256)', [encodeUint(amountIn), encodeUint(minOut)]);
    const sent = await sendTransaction(chainId, signer, { ...gasOpts, to: dep.pool.address, data });
    const receipt = await waitForReceipt(chainId, sent.hash, { timeoutMs: 120000, intervalMs: 1200 });
    if (receipt.status !== '0x1') throw new Error(`Swap reverted (${sent.hash})`);
    return {
      txHash: sent.hash,
      explorer: `${chain.explorer}/tx/${sent.hash}`,
      amountInUi: amountText,
      amountInSymbol: dep.token.symbol,
      amountOutUi: formatUnits(out, 18),
      amountOutSymbol: chain.nativeSymbol,
      expectedRaw: out.toString(),
    };
  }

  async swapSolana(direction, amountText) {
    const dep = this.deployments().chains?.solana;
    if (!dep?.pool?.vault) throw new Error('No Solana deployment');
    if (!loadSolanaSigners()) throw new Error('No Solana signer on this server (testnet swaps need local .testnet/wallets.json or TESTNET_SOLANA_* env vars)');
    if (direction === 'buy') {
      const lamports = parseSolAmount(amountText);
      const res = await executeSolanaSwap({ direction: 'buy', amount: lamports });
      return {
        txHash: res.signature,
        explorer: res.explorer,
        amountInUi: amountText,
        amountInSymbol: 'SOL',
        amountOutUi: (Number(BigInt(res.amountOut)) / Number(TOKEN_MULTIPLIER)).toString(),
        amountOutSymbol: dep.token.symbol,
        expectedRaw: res.amountOut,
      };
    }
    const amount = parseTokenAmount(amountText);
    const res = await executeSolanaSwap({ direction: 'sell', amount });
    return {
      txHash: res.signature,
      explorer: res.explorer,
      amountInUi: amountText,
      amountInSymbol: dep.token.symbol,
      amountOutUi: (Number(BigInt(res.amountOut)) / 1e9).toString(),
      amountOutSymbol: 'SOL',
      expectedRaw: res.amountOut,
    };
  }

  async historyEntry(entry) {
    return entry;
  }

  async getState() {
    const deployments = this.deployments();
    const chains = CHAIN_ORDER.filter((id) => deployments.chains?.[id]);
    const list = await Promise.all(chains.map(async (id) => {
      const base = this.descriptor(id);
      try {
        const live = await this.readChainLive(id);
        let normalized = null;
        try { normalized = this.normalizedPrice(id, live); } catch { /* ignore */ }
        return { ...base, live: { ...live, indexPrice: normalized?.price ?? null }, liveError: null };
      } catch (err) {
        return { ...base, live: null, liveError: err.message };
      }
    }));
    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      note: 'Testnet only. Tokens and pools have no real value. Swaps are real testnet transactions when a local/env testnet signer is available.',
      chains: list,
      history: this.history,
      swapCount: this.history.length,
    };
  }
}
