// Zero-dependency Solana devnet client: ed25519 signing, legacy transactions, SPL Token
// instructions and a scripted constant-product liquidity vault (atomic SOL<->token swaps).
// TESTNET ONLY. Keys live in the git-ignored `.testnet/wallets.json` or env vars.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { base58Encode, base58Decode } from './base58.js';
import { DEPLOYMENTS } from './deployments.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(moduleDir, '..', '..');
export const SOLANA_RPC = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
export const SOLANA_CHAIN = Object.freeze({
  id: 'solana', name: 'Solana Devnet', short: 'Solana Devnet', chainId: 'devnet',
  nativeSymbol: 'SOL', tokenSymbol: 'LLT', explorer: 'https://explorer.solana.com', explorerSuffix: '?cluster=devnet',
});
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const FEE_BPS = 30;
export const TOKEN_DECIMALS = 6;
export const TOKEN_MULTIPLIER = 10n ** BigInt(TOKEN_DECIMALS);
const SOL_LAMPORTS = 1_000_000_000n;

// ------------------------------------------------------------------ keys

export function generateSolanaKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url');
  const secretRaw = Buffer.concat([seed, pub]);
  return { address: base58Encode(pub), secretKey: base58Encode(secretRaw) };
}

function keypairFromSecret(secretB58) {
  const raw = base58Decode(secretB58);
  if (raw.length !== 64) throw new Error('Solana secret key must be 64 bytes');
  return { seed: Buffer.from(raw.subarray(0, 32)), publicKey: Buffer.from(raw.subarray(32, 64)) };
}

function signEd25519(message, secretB58) {
  const { seed, publicKey } = keypairFromSecret(secretB58);
  const key = crypto.createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: publicKey.toString('base64url') },
    format: 'jwk',
  });
  return crypto.sign(null, message, key);
}

// ------------------------------------------------------------------ wallets / deployments

// Local throwaway wallets are only read from a local checkout, never on hosted/serverless
// deployments. Paths are assembled at runtime so the hosted server bundler never traces
// `.testnet/*` into the deployed bundle.
function isHostedRuntime() {
  return Boolean(
    process.env.NETLIFY || process.env.NETLIFY_SITE_ID || process.env.SITE_ID
    || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT || process.env.VERCEL,
  );
}

function localTestnetDir() {
  return path.join(REPO_ROOT, ['.test', 'net'].join(''));
}

export function walletsFile() {
  return path.join(localTestnetDir(), ['wallet', 's.json'].join(''));
}

export function loadWallets() {
  if (isHostedRuntime()) return {};
  try { return JSON.parse(fs.readFileSync(walletsFile(), 'utf8')); } catch { return {}; }
}

export function saveWallets(data) {
  const file = walletsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
}

export function loadDeployments() {
  // Clone so callers can mutate freely without touching the shared embedded constant.
  return JSON.parse(JSON.stringify(DEPLOYMENTS));
}

/** Returns main + vault secret keys (env overrides supported for hosted deployments). */
export function loadSolanaSigners() {
  const wallets = loadWallets();
  const mainSecret = process.env.TESTNET_SOLANA_SECRET_KEY || wallets?.solana?.secretKey;
  const vaultSecret = process.env.TESTNET_SOLANA_VAULT_SECRET_KEY || wallets?.solana?.vault?.secretKey;
  if (!mainSecret || !vaultSecret) return null;
  const main = keypairFromSecret(mainSecret);
  const vault = keypairFromSecret(vaultSecret);
  return {
    main: { address: base58Encode(main.publicKey), publicKey: main.publicKey, secretKey: mainSecret },
    vault: { address: base58Encode(vault.publicKey), publicKey: vault.publicKey, secretKey: vaultSecret },
  };
}

// ------------------------------------------------------------------ RPC

let solRpcId = 1;
export async function solRpc(method, params = [], { timeoutMs = 25000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(SOLANA_RPC, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: solRpcId++, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { throw new Error(`Solana RPC non-JSON HTTP ${res.status}`); }
      if (json.error) {
        const msg = json.error.message || JSON.stringify(json.error);
        const err = new Error(msg);
        err.rateLimited = res.status === 429 || /rate limit|too many requests/i.test(msg);
        throw err;
      }
      return json.result;
    } catch (err) {
      const rateLimited = err.rateLimited || /rate limit|too many requests|429/i.test(String(err.message));
      if (!rateLimited || attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
    }
  }
}

export async function solBalance(address) {
  const out = await solRpc('getBalance', [address, { commitment: 'confirmed' }]);
  return out.value; // lamports
}

export async function tokenBalance(tokenAccount) {
  const out = await solRpc('getTokenAccountBalance', [tokenAccount, { commitment: 'confirmed' }]);
  return out.value; // { amount, decimals, uiAmountString }
}

export async function rentExempt(space = 0) {
  return solRpc('getMinimumBalanceForRentExemption', [space, { commitment: 'confirmed' }]);
}

// ------------------------------------------------------------------ tx serialization

function u32LE(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(Number(n) >>> 0);
  return b;
}

function u64LE(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function shortvec(n) {
  const out = [];
  let v = Number(n);
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    if (v) out.push(b | 0x80);
    else { out.push(b); break; }
  }
  return Buffer.from(out);
}

function pubkeyBytes(address) {
  const raw = base58Decode(address);
  if (raw.length !== 32) throw new Error(`Invalid Solana public key: ${address}`);
  return Buffer.from(raw);
}

const SYSTEM = (pubkey) => ({ pubkey, isSigner: false, isWritable: false });
export const SYSTEM_PROGRAM_ID = SYSTEM_PROGRAM;
export const TOKEN_PROGRAM_ID = TOKEN_PROGRAM;

export function ixSystemTransfer(from, to, lamports) {
  return {
    programId: SYSTEM_PROGRAM,
    keys: [
      { pubkey: from, isSigner: true, isWritable: true },
      { pubkey: to, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([u32LE(2), u64LE(lamports)]),
  };
}

export function ixCreateAccount(payer, newAccount, lamports, space, owner) {
  return {
    programId: SYSTEM_PROGRAM,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: newAccount, isSigner: true, isWritable: true },
    ],
    data: Buffer.concat([u32LE(0), u64LE(lamports), u64LE(space), pubkeyBytes(owner)]),
  };
}

export function ixInitializeMint2(mint, decimals, mintAuthority) {
  return {
    programId: TOKEN_PROGRAM,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: Buffer.concat([Buffer.from([20, decimals]), pubkeyBytes(mintAuthority), Buffer.alloc(4)]),
  };
}

export function ixInitializeAccount3(account, mint, owner) {
  return {
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([18]), pubkeyBytes(owner)]),
  };
}

export function ixMintTo(mint, destination, authority, amount) {
  return {
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([7]), u64LE(amount)]),
  };
}

export function ixTokenTransfer(source, destination, owner, amount) {
  return {
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([3]), u64LE(amount)]),
  };
}

export function buildLegacyTransaction({ payer, recentBlockhash, instructions, signerSecrets }) {
  const metas = new Map();
  const add = (meta, force = {}) => {
    const prev = metas.get(meta.pubkey) || { pubkey: meta.pubkey, isSigner: false, isWritable: false };
    prev.isSigner = prev.isSigner || !!meta.isSigner || !!force.isSigner;
    prev.isWritable = prev.isWritable || !!meta.isWritable || !!force.isWritable;
    metas.set(meta.pubkey, prev);
  };
  add({ pubkey: payer, isSigner: true, isWritable: true }, { isSigner: true, isWritable: true });
  for (const ix of instructions) {
    for (const k of ix.keys) add(k);
    add({ pubkey: ix.programId, isSigner: false, isWritable: false });
  }
  const all = [...metas.values()];
  const payerMeta = all.find((k) => k.pubkey === payer);
  const others = all.filter((k) => k.pubkey !== payer);
  const order = [
    payerMeta,
    ...others.filter((k) => k.isSigner && k.isWritable),
    ...others.filter((k) => k.isSigner && !k.isWritable),
    ...others.filter((k) => !k.isSigner && k.isWritable),
    ...others.filter((k) => !k.isSigner && !k.isWritable),
  ];
  const index = new Map(order.map((k, i) => [k.pubkey, i]));
  const numSigners = order.filter((k) => k.isSigner).length;
  const numReadonlySigned = order.slice(0, numSigners).filter((k) => !k.isWritable).length;
  const numReadonlyUnsigned = order.slice(numSigners).filter((k) => !k.isWritable).length;
  const header = Buffer.from([numSigners, numReadonlySigned, numReadonlyUnsigned]);
  const keysBuf = Buffer.concat([shortvec(order.length), ...order.map((k) => pubkeyBytes(k.pubkey))]);
  const blockhash = Buffer.from(base58Decode(recentBlockhash));
  const ixParts = [shortvec(instructions.length)];
  for (const ix of instructions) {
    ixParts.push(Buffer.from([index.get(ix.programId)]));
    ixParts.push(shortvec(ix.keys.length));
    ixParts.push(Buffer.from(ix.keys.map((k) => index.get(k.pubkey))));
    ixParts.push(shortvec(ix.data.length));
    ixParts.push(ix.data);
  }
  const message = Buffer.concat([header, keysBuf, blockhash, ...ixParts]);
  const signatures = [];
  for (let i = 0; i < numSigners; i++) {
    const key = order[i];
    const secret = signerSecrets[key.pubkey];
    if (!secret) throw new Error(`Missing signer for ${key.pubkey}`);
    signatures.push(signEd25519(message, secret));
  }
  return Buffer.concat([shortvec(numSigners), ...signatures, message]);
}

export async function confirmSignature(signature, { timeoutMs = 60000, intervalMs = 1000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await solRpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]);
    const status = res?.value?.[0];
    if (status) {
      if (status.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
      if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') return status;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for Solana signature ${signature}`);
}

/** Send + confirm a set of instructions. `signers` = [{address, secretKey}], first is the fee payer. */
export async function sendSolanaInstructions(instructions, signers) {
  const payer = signers[0];
  const signerSecrets = Object.fromEntries(signers.map((s) => [s.address, s.secretKey]));
  const latest = await solRpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const recentBlockhash = latest.value.blockhash;
  const tx = buildLegacyTransaction({ payer: payer.address, recentBlockhash, instructions, signerSecrets });
  const base64 = tx.toString('base64');
  let signature;
  try {
    signature = await solRpc('sendTransaction', [base64, { encoding: 'base64', preflightCommitment: 'confirmed' }]);
  } catch (err) {
    // Retry once with a fresh blockhash if it expired while sending.
    if (/expired|blockhash/i.test(String(err.message))) {
      const fresh = await solRpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
      const tx2 = buildLegacyTransaction({ payer: payer.address, recentBlockhash: fresh.value.blockhash, instructions, signerSecrets });
      signature = await solRpc('sendTransaction', [tx2.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
    } else {
      throw err;
    }
  }
  await confirmSignature(signature);
  return signature;
}

// ------------------------------------------------------------------ deployment + vault pool

function explorerTx(signature) {
  return `${SOLANA_CHAIN.explorer}/tx/${signature}${SOLANA_CHAIN.explorerSuffix}`;
}

export async function deploySolana(persistWallets = saveWallets) {
  const deployments = loadDeployments();
  const existing = deployments.chains?.solana;
  if (existing?.mint && existing?.vault) {
    return { deployment: existing, skipped: true };
  }
  const wallets = loadWallets();
  wallets.solana = wallets.solana || {};
  if (!wallets.solana.secretKey) throw new Error('Generate wallets first: node scripts/testnet/generate-wallets.mjs');
  const main = { address: wallets.solana.address, secretKey: wallets.solana.secretKey };
  const ensure = (key) => {
    if (!wallets.solana[key]?.secretKey) wallets.solana[key] = generateSolanaKeypair();
    return wallets.solana[key];
  };
  const vault = ensure('vault');
  const mint = ensure('mint');
  const mainToken = ensure('mainToken');
  const vaultToken = ensure('vaultToken');
  persistWallets(wallets);

  const mainLamports = BigInt(await solBalance(main.address));
  if (mainLamports <= 0n) throw new Error('Solana main wallet has no devnet SOL');
  const [mintRent, tokenRent, systemRent] = await Promise.all([rentExempt(82), rentExempt(165), rentExempt(0)]);

  const liquiditySol = 20_000_000n; // 0.02 SOL into the vault (0.00089088 stays as rent)
  const reserveTokenAmount = 20000n * TOKEN_MULTIPLIER; // 20,000 LLT in the vault
  const mainTokenAmount = 9_980_000n * TOKEN_MULTIPLIER; // rest of 10,000,000 supply
  const txs = {};

  // 1. Mint account
  txs.createMint = await sendSolanaInstructions([
    ixCreateAccount(main.address, mint.address, mintRent, 82, TOKEN_PROGRAM),
    ixInitializeMint2(mint.address, TOKEN_DECIMALS, main.address),
  ], [main, mint]);

  // 2. Token accounts for main + vault
  txs.createTokenAccounts = await sendSolanaInstructions([
    ixCreateAccount(main.address, mainToken.address, tokenRent, 165, TOKEN_PROGRAM),
    ixInitializeAccount3(mainToken.address, mint.address, main.address),
    ixCreateAccount(main.address, vaultToken.address, tokenRent, 165, TOKEN_PROGRAM),
    ixInitializeAccount3(vaultToken.address, mint.address, vault.address),
  ], [main, mainToken, vaultToken]);

  // 3. Mint supply: 9.98M to main, 20k to liquidity vault
  txs.mintSupply = await sendSolanaInstructions([
    ixMintTo(mint.address, mainToken.address, main.address, mainTokenAmount),
    ixMintTo(mint.address, vaultToken.address, main.address, reserveTokenAmount),
  ], [main]);

  // 4. Fund the vault with 0.02 SOL (creates the vault system account)
  txs.fundVault = await sendSolanaInstructions([
    ixSystemTransfer(main.address, vault.address, liquiditySol),
  ], [main]);

  const vaultLamports = await solBalance(vault.address);
  const reserveNative = vaultLamports - systemRent;
  const record = {
    chainId: 'devnet', name: SOLANA_CHAIN.name, short: SOLANA_CHAIN.short, nativeSymbol: 'SOL',
    explorer: `${SOLANA_CHAIN.explorer}${SOLANA_CHAIN.explorerSuffix}`,
    deployer: main.address,
    token: {
      address: mint.address, name: 'LadderLab Test Token', symbol: 'LLT', decimals: TOKEN_DECIMALS,
      totalSupply: '10000000', tokenProgram: TOKEN_PROGRAM,
    },
    pool: {
      type: 'liquidity vault (scripted x*y=k, atomic SOL<->LLT transfers)',
      vault: vault.address, vaultTokenAccount: vaultToken.address,
      mainTokenAccount: mainToken.address, feeBps: 30,
      reserveToken: (Number(reserveTokenAmount) / Number(TOKEN_MULTIPLIER)).toString(),
      reserveNativeLamports: reserveNative.toString(),
      reserveNative: (Number(reserveNative) / 1e9).toString(),
      rentExemptLamports: systemRent,
      initialPriceNative: (Number(reserveNative) / 1e9) / (Number(reserveTokenAmount) / Number(TOKEN_MULTIPLIER)),
    },
    txs: {
      createMint: txs.createMint, createTokenAccounts: txs.createTokenAccounts,
      mintSupply: txs.mintSupply, fundVault: txs.fundVault,
    },
    balanceAfterLamports: (mainLamports - BigInt(mintRent) - BigInt(tokenRent) * 2n - liquiditySol - 25000n).toString(),
    deployedAt: new Date().toISOString(),
  };
  record.balanceAfter = (Number(await solBalance(main.address)) / 1e9).toString();
  record.txs.explorer = {
    createMint: explorerTx(txs.createMint),
    createTokenAccounts: explorerTx(txs.createTokenAccounts),
    mintSupply: explorerTx(txs.mintSupply),
    fundVault: explorerTx(txs.fundVault),
  };
  deployments.chains = deployments.chains || {};
  deployments.chains.solana = record;
  deployments.updatedAt = new Date().toISOString();
  const text = JSON.stringify(deployments, null, 2) + '\n';
  fs.writeFileSync(path.join(REPO_ROOT, 'src', 'testnet', 'deployments.json'), text);
  fs.writeFileSync(path.join(REPO_ROOT, 'src', 'testnet', 'deployments.js'),
    '// Public testnet deployment addresses only (generated from deployments.json). No keys or secrets.\n'
    + '// Embedded as a module so the Netlify Server bundle always has it at runtime.\n'
    + 'export const DEPLOYMENTS = ' + JSON.stringify(deployments, null, 2) + ';\n');
  fs.writeFileSync(path.join(localTestnetDir(), ['deployment', 's.json'].join('')), text);
  return { deployment: record, skipped: false };
}

let cachedSystemRent = null;
async function systemRentExempt() {
  if (cachedSystemRent === null) cachedSystemRent = BigInt(await rentExempt(0));
  return cachedSystemRent;
}

export async function readSolanaPool() {
  const deployments = loadDeployments();
  const d = deployments.chains?.solana;
  if (!d?.pool) throw new Error('Solana testnet not deployed');
  // One batched RPC call for the four accounts we need (public devnet RPC rate-limits aggressively).
  const [systemRent, accounts] = await Promise.all([
    systemRentExempt(),
    solRpc('getMultipleAccounts', [[d.pool.vault, d.deployer, d.pool.vaultTokenAccount, d.pool.mainTokenAccount], { encoding: 'jsonParsed', commitment: 'confirmed' }]),
  ]);
  const [vaultAcc, mainAcc, vaultTokAcc, mainTokAcc] = accounts?.value || [];
  if (!vaultAcc || !vaultTokAcc || !mainTokAcc) throw new Error('Solana vault accounts not found on devnet');
  const vaultLamports = BigInt(vaultAcc.lamports);
  const mainLamports = BigInt(mainAcc ? mainAcc.lamports : 0);
  const tokenAmountOf = (acc) => BigInt(acc?.data?.parsed?.info?.tokenAmount?.amount ?? '0');
  const reserveToken = tokenAmountOf(vaultTokAcc);
  const mainToken = tokenAmountOf(mainTokAcc);
  const reserveNative = vaultLamports - systemRent;
  const price = reserveToken > 0n
    ? (Number(reserveNative) / 1e9) / (Number(reserveToken) / Number(TOKEN_MULTIPLIER))
    : 0;
  return {
    reserveToken: reserveToken.toString(),
    reserveTokenRaw: reserveToken.toString(),
    reserveTokenUi: (Number(reserveToken) / Number(TOKEN_MULTIPLIER)).toString(),
    reserveNativeLamports: reserveNative.toString(),
    reserveNativeRaw: reserveNative.toString(),
    reserveNative: (Number(reserveNative) / 1e9).toString(),
    reserveNativeUi: (Number(reserveNative) / 1e9).toString(),
    priceNativePerToken: price,
    swaps: null,
    mainNativeLamports: mainLamports.toString(),
    mainNative: (Number(mainLamports) / 1e9).toString(),
    mainNativeUi: (Number(mainLamports) / 1e9).toString(),
    mainToken: mainToken.toString(),
    mainTokenUi: (Number(mainToken) / Number(TOKEN_MULTIPLIER)).toString(),
    vaultLamports: vaultLamports.toString(),
    rentExemptLamports: systemRent.toString(),
    updatedAt: new Date().toISOString(),
  };
}

function swapOut(reserveIn, reserveOut, amountIn) {
  const inWithFee = BigInt(amountIn) * BigInt(10000 - FEE_BPS);
  return (inWithFee * BigInt(reserveOut)) / (BigInt(reserveIn) * 10000n + inWithFee);
}

/** Execute a real devnet vault swap: buy = SOL -> LLT, sell = LLT -> SOL. */
export async function executeSolanaSwap({ direction, amount }) {
  const deployments = loadDeployments();
  const d = deployments.chains?.solana;
  if (!d?.pool) throw new Error('Solana testnet not deployed');
  const signers = loadSolanaSigners();
  if (!signers) throw new Error('No Solana signer keys on this server (testnet swaps require local .testnet/wallets.json or TESTNET_SOLANA_* env vars)');
  if (signers.main.address !== d.deployer || signers.vault.address !== d.pool.vault) {
    throw new Error('Solana signer keys do not match the recorded deployment');
  }
  const [tok, vaultLamports, systemRent] = await Promise.all([
    tokenBalance(d.pool.vaultTokenAccount), solBalance(d.pool.vault), rentExempt(0),
  ]);
  const reserveToken = BigInt(tok.amount);
  const reserveNative = BigInt(vaultLamports) - BigInt(systemRent);
  if (reserveToken <= 0n || reserveNative <= 0n) throw new Error('Solana pool has no reserves');

  if (direction === 'buy') {
    const amountIn = BigInt(amount); // lamports
    if (amountIn <= 0n) throw new Error('Amount must be positive');
    if (amountIn > 500_000_000n) throw new Error('Amount too large for the test pool');
    const out = swapOut(reserveNative, reserveToken, amountIn);
    if (out <= 0n || out >= reserveToken) throw new Error('Swap output out of range');
    const signature = await sendSolanaInstructions([
      ixSystemTransfer(signers.main.address, signers.vault.address, amountIn),
      ixTokenTransfer(d.pool.vaultTokenAccount, d.pool.mainTokenAccount, signers.vault.address, out),
    ], [signers.main, signers.vault]);
    return { signature, explorer: explorerTx(signature), direction, amountIn: amountIn.toString(), amountOut: out.toString() };
  }
  if (direction === 'sell') {
    const amountIn = BigInt(amount); // token base units (6 decimals)
    if (amountIn <= 0n) throw new Error('Amount must be positive');
    if (amountIn > 500_000n * TOKEN_MULTIPLIER) throw new Error('Amount too large for the test pool');
    const out = swapOut(reserveToken, reserveNative, amountIn);
    if (out <= 0n || out >= reserveNative) throw new Error('Swap output out of range');
    const signature = await sendSolanaInstructions([
      ixTokenTransfer(d.pool.mainTokenAccount, d.pool.vaultTokenAccount, signers.main.address, amountIn),
      ixSystemTransfer(signers.vault.address, signers.main.address, out),
    ], [signers.main, signers.vault]);
    return { signature, explorer: explorerTx(signature), direction, amountIn: amountIn.toString(), amountOut: out.toString() };
  }
  throw new Error(`Unknown swap direction: ${direction}`);
}

export function parseSolAmount(text) {
  const s = String(text).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('Invalid SOL amount');
  const [w, f = ''] = s.split('.');
  if (f.length > 9) throw new Error('Too many decimals for SOL');
  return BigInt(w) * SOL_LAMPORTS + BigInt((f + '0'.repeat(9)).slice(0, 9));
}

export function parseTokenAmount(text) {
  const s = String(text).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('Invalid token amount');
  const [w, f = ''] = s.split('.');
  if (f.length > TOKEN_DECIMALS) throw new Error('Too many decimals for token');
  return BigInt(w) * TOKEN_MULTIPLIER + BigInt((f + '0'.repeat(TOKEN_DECIMALS)).slice(0, TOKEN_DECIMALS));
}
