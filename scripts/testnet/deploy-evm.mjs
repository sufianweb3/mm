// Deploy the LadderLab testnet token + constant-product pool on Ethereum Sepolia and BSC testnet.
// TESTNET ONLY. Uses the git-ignored `.testnet/wallets.json` (or env TESTNET_EVM_PRIVATE_KEY).
// Usage: node scripts/testnet/deploy-evm.mjs [sepolia|bsc|all]
import fs from 'node:fs';
import path from 'node:path';
import { ARTIFACTS } from '../../src/testnet/evm/artifacts.js';
import {
  EVM_CHAINS, REPO_ROOT, rpc, sendTransaction, waitForReceipt, loadEvmSigner,
  encodeTokenConstructorArgs, encodeCall, encodeAddress, encodeUint,
  callContract, decodeUint, parseUnits, formatUnits, evmBalance,
} from '../../src/testnet/evm.js';

const target = (process.argv[2] || 'all').toLowerCase();
const chains = target === 'all' ? ['sepolia', 'bsc'] : [target];
const deploymentsFile = path.join(REPO_ROOT, 'src', 'testnet', 'deployments.json');
const localFile = path.join(REPO_ROOT, '.testnet', 'deployments.json');

const DEPLOY = {
  sepolia: { tokenAmount: '20000', nativeAmount: '0.01' },
  bsc: { tokenAmount: '20000', nativeAmount: '0.0002', gasPriceWei: 100000000n }, // 0.1 gwei network minimum
};
const txOpts = (chainId, extra) => ({
  ...extra,
  ...(DEPLOY[chainId]?.gasPriceWei ? { gasPrice: DEPLOY[chainId].gasPriceWei } : {}),
});
const TOKEN_NAME = 'LadderLab Test Token';
const TOKEN_SYMBOL = 'LLT';
const TOKEN_SUPPLY = '10000000';

function loadDeployments() {
  if (fs.existsSync(deploymentsFile)) {
    try { return JSON.parse(fs.readFileSync(deploymentsFile, 'utf8')); } catch { /* reset */ }
  }
  return { updatedAt: null, note: 'Public testnet deployment addresses only. No keys or secrets.', chains: {} };
}

function saveDeployments(data) {
  data.updatedAt = new Date().toISOString();
  const text = JSON.stringify(data, null, 2) + '\n';
  fs.mkdirSync(path.dirname(deploymentsFile), { recursive: true });
  fs.writeFileSync(deploymentsFile, text);
  fs.writeFileSync(path.join(REPO_ROOT, 'src', 'testnet', 'deployments.js'),
    '// Public testnet deployment addresses only (generated from deployments.json). No keys or secrets.\n'
    + '// Embedded as a module so the Netlify Server bundle always has it at runtime.\n'
    + 'export const DEPLOYMENTS = ' + JSON.stringify(data, null, 2) + ';\n');
  fs.mkdirSync(path.dirname(localFile), { recursive: true });
  fs.writeFileSync(localFile, text);
}

async function waitOk(chainId, label, sent) {
  const receipt = await waitForReceipt(chainId, sent.hash, { timeoutMs: 180000 });
  const ok = receipt.status === '0x1';
  console.log(`  ${label}: ${sent.hash} -> block ${parseInt(receipt.blockNumber, 16)} ${ok ? 'OK' : 'FAILED'} gas ${parseInt(receipt.gasUsed, 16)}`);
  if (!ok) throw new Error(`${label} reverted (${sent.hash})`);
  return receipt;
}

async function deployChain(chainId, data) {
  const chain = EVM_CHAINS[chainId];
  const existing = data.chains?.[chainId] || {};
  if (existing.pool?.address && existing.txs?.addLiquidity) {
    console.log(`${chain.name}: already deployed, skipping (delete src/testnet/deployments.json to redeploy).`);
    return;
  }
  const signer = loadEvmSigner(chainId);
  if (!signer) throw new Error('No EVM signer. Run node scripts/testnet/generate-wallets.mjs first.');
  console.log(`\n${chain.name} (chain ${chain.chainId}) · deployer ${signer.address}`);
  const balBefore = await evmBalance(chainId, signer.address);
  console.log(`  balance before: ${balBefore} ${chain.nativeSymbol}`);
  if (balBefore <= 0) throw new Error(`Deployer has no ${chain.nativeSymbol} for gas on ${chain.name}`);

  const deploy = DEPLOY[chainId];
  const tokenAmount = parseUnits(deploy.tokenAmount, 18);
  const nativeAmount = parseUnits(deploy.nativeAmount, 18);
  const supply = parseUnits(TOKEN_SUPPLY, 18);
  const fees = { totalWei: 0n };
  const record = { ...existing, chainId: chain.chainId, name: chain.name, short: chain.short, nativeSymbol: chain.nativeSymbol, explorer: chain.explorer, deployer: signer.address, txs: { ...(existing.txs || {}) } };
  const persist = () => {
    data.chains = data.chains || {};
    data.chains[chainId] = record;
    saveDeployments(data);
  };

  // 1. Token (skipped if a previous run already deployed it)
  let tokenAddress = existing.token?.address || null;
  if (!tokenAddress) {
    const tokenInit = ARTIFACTS.TestToken.bytecode + encodeTokenConstructorArgs(TOKEN_NAME, TOKEN_SYMBOL, supply, signer.address);
    const sentToken = await sendTransaction(chainId, signer, txOpts(chainId, { data: tokenInit }));
    const tokenReceipt = await waitOk(chainId, 'deploy token', sentToken);
    fees.totalWei += BigInt(tokenReceipt.gasUsed) * sentToken.gasPrice;
    tokenAddress = tokenReceipt.contractAddress;
    record.token = { address: tokenAddress, name: TOKEN_NAME, symbol: TOKEN_SYMBOL, decimals: 18, totalSupply: TOKEN_SUPPLY };
    record.txs.deployToken = sentToken.hash;
    persist();
  } else {
    console.log(`  token already deployed at ${tokenAddress}`);
    record.token = { address: tokenAddress, name: TOKEN_NAME, symbol: TOKEN_SYMBOL, decimals: 18, totalSupply: TOKEN_SUPPLY };
  }

  // 2. Pool
  let poolAddress = existing.pool?.address || null;
  if (!poolAddress) {
    const poolInit = ARTIFACTS.MiniPool.bytecode + encodeAddress(tokenAddress);
    const sentPool = await sendTransaction(chainId, signer, txOpts(chainId, { data: poolInit }));
    const poolReceipt = await waitOk(chainId, 'deploy pool', sentPool);
    fees.totalWei += BigInt(poolReceipt.gasUsed) * sentPool.gasPrice;
    poolAddress = poolReceipt.contractAddress;
    record.pool = { address: poolAddress, type: 'MiniPool x*y=k', feeBps: 30 };
    record.txs.deployPool = sentPool.hash;
    persist();
  }

  // 3. Approve pool for max uint256
  if (!record.txs.approve) {
    const approveData = encodeCall('approve(address,uint256)', [encodeAddress(poolAddress), 'f'.repeat(64)]);
    const sentApprove = await sendTransaction(chainId, signer, txOpts(chainId, { to: tokenAddress, data: approveData }));
    const approveReceipt = await waitOk(chainId, 'approve pool', sentApprove);
    fees.totalWei += BigInt(approveReceipt.gasUsed) * sentApprove.gasPrice;
    record.txs.approve = sentApprove.hash;
    persist();
  }

  // 4. Add liquidity (token + native coin)
  if (!record.txs.addLiquidity) {
    const addData = encodeCall('addLiquidity(uint256)', [encodeUint(tokenAmount)]);
    const sentAdd = await sendTransaction(chainId, signer, txOpts(chainId, { to: poolAddress, data: addData, value: nativeAmount }));
    const addReceipt = await waitOk(chainId, 'add liquidity', sentAdd);
    fees.totalWei += BigInt(addReceipt.gasUsed) * sentAdd.gasPrice;
    record.txs.addLiquidity = sentAdd.hash;
    persist();
  }

  // Read back reserves + on-chain metadata
  const reserves = await callContract(chainId, poolAddress, encodeCall('getReserves()'));
  const [reserveToken, reserveNative, swaps] = [decodeUint(reserves, 0), decodeUint(reserves, 1), decodeUint(reserves, 2)];
  const priceNative = Number(reserveNative) / Number(reserveToken);
  const balAfter = await evmBalance(chainId, signer.address);
  record.pool = {
    address: poolAddress, type: 'MiniPool x*y=k', feeBps: 30,
    reserveToken: formatUnits(reserveToken, 18), reserveNative: formatUnits(reserveNative, 18),
    initialPriceNative: priceNative, swaps: Number(swaps),
  };
  record.gasSpentNative = Number(fees.totalWei) / 1e18;
  record.balanceAfter = balAfter;
  record.deployedAt = new Date().toISOString();
  persist();
  console.log(`  token ${TOKEN_SYMBOL}: ${tokenAddress}`);
  console.log(`  pool: ${poolAddress}`);
  console.log(`  reserves: ${formatUnits(reserveToken, 18)} ${TOKEN_SYMBOL} / ${formatUnits(reserveNative, 18)} ${chain.nativeSymbol} · price ${priceNative} ${chain.nativeSymbol}/LLT`);
  console.log(`  gas spent (this run): ${record.gasSpentNative} ${chain.nativeSymbol} · balance after: ${balAfter} ${chain.nativeSymbol}`);
  console.log(`  explorer: ${chain.explorer}/address/${poolAddress}`);
}

const data = loadDeployments();
for (const chainId of chains) {
  if (!EVM_CHAINS[chainId]) { console.error(`Unknown chain ${chainId}`); process.exit(1); }
  await deployChain(chainId, data);
}
saveDeployments(data);
console.log('\nSaved deployment addresses to src/testnet/deployments.json (public; no secrets).');
