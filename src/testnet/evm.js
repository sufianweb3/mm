// Zero-dependency EVM testnet client: secp256k1 signing (RFC 6979), RLP, legacy tx, ABI helpers.
// TESTNET ONLY. Private keys are read from the git-ignored `.testnet/wallets.json` or env vars
// and are never returned by API responses.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(moduleDir, '..', '..');

export const EVM_CHAINS = Object.freeze({
  sepolia: {
    id: 'sepolia', name: 'Ethereum Sepolia', short: 'ETH Sepolia', chainId: 11155111,
    nativeSymbol: 'ETH', explorer: 'https://sepolia.etherscan.io',
    rpcs: ['https://sepolia.drpc.org', 'https://1rpc.io/sepolia'],
    envRpc: 'SEPOLIA_RPC_URL',
  },
  bsc: {
    id: 'bsc', name: 'BNB Smart Chain Testnet', short: 'BNB Testnet', chainId: 97,
    nativeSymbol: 'tBNB', explorer: 'https://testnet.bscscan.com',
    rpcs: ['https://bsc-testnet.drpc.org', 'https://bsc-testnet-dataseed.bnbchain.org', 'https://bsc-testnet.bnbchain.org', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545'],
    envRpc: 'BSC_TESTNET_RPC_URL',
  },
});

// ------------------------------------------------------------------ hashing / keys

export function keccak256(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input).replace(/^0x/, ''), 'hex');
  return crypto.createHash('keccak-256').update(buf).digest();
}

export function keccak256Hex(input) {
  return '0x' + keccak256(input).toString('hex');
}

function toChecksumAddress(address) {
  const lower = String(address).toLowerCase().replace(/^0x/, '');
  const hash = crypto.createHash('keccak-256').update(lower).digest('hex');
  let out = '0x';
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out;
}

const SECP_P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP_G = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};

function mod(a, m = SECP_P) {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function powMod(base, exp, m) {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

function pointAdd(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.x === b.x && mod(a.y + b.y) === 0n) return null;
  let lam;
  if (a.x === b.x && a.y === b.y) lam = mod((3n * a.x * a.x) * powMod(2n * a.y, SECP_P - 2n, SECP_P));
  else lam = mod((b.y - a.y) * powMod(b.x - a.x, SECP_P - 2n, SECP_P));
  const x = mod(lam * lam - a.x - b.x);
  const y = mod(lam * (a.x - x) - a.y);
  return { x, y };
}

function pointMul(k, point = SECP_G) {
  let result = null;
  let addend = point;
  let n = k;
  while (n > 0n) {
    if (n & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    n >>= 1n;
  }
  return result;
}

function bufToBig(buf) { return BigInt('0x' + Buffer.from(buf).toString('hex')); }
function bigToBuf(n, len = 32) { return Buffer.from(n.toString(16).padStart(len * 2, '0'), 'hex'); }

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

/** RFC 6979 deterministic ECDSA over secp256k1. Returns { r, s, recid }. */
function signDigest(digest, privBuf) {
  const d = bufToBig(privBuf);
  const z = bufToBig(digest);
  let v = Buffer.alloc(32, 1);
  let k = Buffer.alloc(32, 0);
  k = hmacSha256(k, Buffer.concat([v, Buffer.from([0]), privBuf, digest]));
  v = hmacSha256(k, v);
  k = hmacSha256(k, Buffer.concat([v, Buffer.from([1]), privBuf, digest]));
  v = hmacSha256(k, v);
  let nonce;
  for (;;) {
    v = hmacSha256(k, v);
    const cand = bufToBig(v);
    if (cand >= 1n && cand < SECP_N) { nonce = cand; break; }
    k = hmacSha256(k, Buffer.concat([v, Buffer.from([0])]));
    v = hmacSha256(k, v);
  }
  const R = pointMul(nonce, SECP_G);
  const r = R.x % SECP_N;
  if (r === 0n) throw new Error('invalid ECDSA r');
  let s = mod(powMod(nonce, SECP_N - 2n, SECP_N) * (z + r * d), SECP_N);
  if (s === 0n) throw new Error('invalid ECDSA s');
  let recid = Number(R.y & 1n) | (R.x >= SECP_N ? 2 : 0);
  if (s > SECP_N / 2n) {
    s = SECP_N - s;
    recid ^= 1;
  }
  return { r, s, recid };
}

export function evmAddressFromPrivateKey(privateKey) {
  const priv = Buffer.from(String(privateKey).replace(/^0x/, ''), 'hex');
  if (priv.length !== 32) throw new Error('EVM private key must be 32 bytes');
  const pub = pointMul(bufToBig(priv), SECP_G);
  if (!pub) throw new Error('invalid private key');
  const raw = Buffer.concat([bigToBuf(pub.x), bigToBuf(pub.y)]);
  return toChecksumAddress(keccak256(raw).subarray(12).toString('hex'));
}

// ------------------------------------------------------------------ RLP + legacy tx

function intToMinBytes(n) {
  if (n === 0n) return Buffer.alloc(0);
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return Buffer.from(hex, 'hex');
}

function rlpLength(len, offset) {
  if (len < 56) return Buffer.from([offset + len]);
  const lenBytes = intToMinBytes(BigInt(len));
  return Buffer.concat([Buffer.from([offset + 55 + lenBytes.length]), lenBytes]);
}

function rlpEncode(item) {
  if (Array.isArray(item)) {
    const payload = Buffer.concat(item.map(rlpEncode));
    return Buffer.concat([rlpLength(payload.length, 0xc0), payload]);
  }
  const buf = Buffer.isBuffer(item) ? item : intToMinBytes(BigInt(item));
  if (buf.length === 1 && buf[0] < 0x80) return buf;
  return Buffer.concat([rlpLength(buf.length, 0x80), buf]);
}

export function signLegacyTx({ nonce, gasPrice, gasLimit, to, value, data, chainId, privateKey }) {
  const priv = Buffer.from(String(privateKey).replace(/^0x/, ''), 'hex');
  const toBuf = to ? Buffer.from(String(to).replace(/^0x/, ''), 'hex') : Buffer.alloc(0);
  const dataBuf = data ? Buffer.from(String(data).replace(/^0x/, ''), 'hex') : Buffer.alloc(0);
  const fields = [
    intToMinBytes(BigInt(nonce)), intToMinBytes(BigInt(gasPrice)), intToMinBytes(BigInt(gasLimit)),
    toBuf, intToMinBytes(BigInt(value)), dataBuf,
  ];
  const unsigned = rlpEncode([...fields, intToMinBytes(BigInt(chainId)), Buffer.alloc(0), Buffer.alloc(0)]);
  const digest = keccak256(unsigned);
  const { r, s, recid } = signDigest(digest, priv);
  const v = BigInt(chainId) * 2n + 35n + BigInt(recid);
  const raw = rlpEncode([...fields, intToMinBytes(v), intToMinBytes(r), intToMinBytes(s)]);
  return { raw: '0x' + raw.toString('hex'), hash: '0x' + keccak256(raw).toString('hex') };
}

// ------------------------------------------------------------------ ABI helpers

function pad32(hexNo0x) {
  return hexNo0x.padStart(64, '0');
}

export function encodeUint(value) {
  const n = BigInt(value);
  if (n < 0n) throw new Error('negative uint');
  return n.toString(16).padStart(64, '0');
}

export function encodeAddress(address) {
  return String(address).toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

function encodeStaticString(str) {
  const bytes = Buffer.from(str, 'utf8');
  return { len: encodeUint(bytes.length), data: bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0') };
}

/** ABI-encode constructor args for TestToken(string name, string symbol, uint256 supply, address to). */
export function encodeTokenConstructorArgs(name, symbol, supply, to) {
  const headSize = 4 * 32;
  const a = encodeStaticString(name);
  const b = encodeStaticString(symbol);
  const aOffset = headSize;
  const bOffset = headSize + 32 + a.data.length / 2;
  return encodeUint(aOffset) + encodeUint(bOffset) + encodeUint(supply) + encodeAddress(to)
    + a.len + a.data + b.len + b.data;
}

export function functionSelector(signature) {
  return keccak256(Buffer.from(signature, 'utf8')).toString('hex').slice(0, 8);
}

export function encodeCall(signature, args = []) {
  return '0x' + functionSelector(signature) + args.map((a) => a.replace(/^0x/, '')).join('');
}

export function decodeUint(hex, index = 0) {
  const clean = String(hex).replace(/^0x/, '');
  const word = clean.slice(index * 64, index * 64 + 64);
  if (word.length < 64) throw new Error('short return data');
  return BigInt('0x' + word);
}

export function decodeUintArray(hex, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(decodeUint(hex, i));
  return out;
}

// ------------------------------------------------------------------ RPC

let rpcId = 1;
export function rpcUrl(chainId) {
  const chain = EVM_CHAINS[chainId];
  if (!chain) throw new Error(`Unknown EVM chain: ${chainId}`);
  const envUrl = chain.envRpc ? process.env[chain.envRpc] : null;
  return envUrl && envUrl.startsWith('http') ? envUrl : chain.rpcs[0];
}

export async function rpc(chainId, method, params = [], { timeoutMs = 20000 } = {}) {
  const chain = EVM_CHAINS[chainId];
  if (!chain) throw new Error(`Unknown EVM chain: ${chainId}`);
  const urls = [];
  if (chain.envRpc && process.env[chain.envRpc]) urls.push(process.env[chain.envRpc]);
  urls.push(...chain.rpcs);
  let lastErr;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'LadderLab-Testnet/1.0' },
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { throw new Error(`non-JSON HTTP ${res.status} from ${url}`); }
      if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
      return json.result;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`${method} failed on all RPCs: ${lastErr?.message || lastErr}`);
}

export async function evmBalance(chainId, address) {
  const hex = await rpc(chainId, 'eth_getBalance', [address, 'latest']);
  return Number(BigInt(hex)) / 1e18;
}

export async function waitForReceipt(chainId, txHash, { timeoutMs = 120000, intervalMs = 1500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const receipt = await rpc(chainId, 'eth_getTransactionReceipt', [txHash]);
    if (receipt) return receipt;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for receipt ${txHash}`);
}

// ------------------------------------------------------------------ wallet / signer

// Local throwaway wallets are only read from a local checkout, never on hosted/serverless
// deployments (where keys must come from testnet-only env vars). The path is assembled at
// runtime so the hosted server bundler never traces `.testnet/wallets.json` into the bundle.
function isHostedRuntime() {
  return Boolean(
    process.env.NETLIFY || process.env.NETLIFY_SITE_ID || process.env.SITE_ID
    || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT || process.env.VERCEL,
  );
}

export function localWalletsFile() {
  return path.join(REPO_ROOT, ['.test', 'net'].join(''), ['wallet', 's.json'].join(''));
}

export function loadEvmSigner(chainId = null) {
  const envKey = chainId === 'sepolia'
    ? (process.env.TESTNET_SEPOLIA_PRIVATE_KEY || process.env.TESTNET_EVM_PRIVATE_KEY)
    : (process.env.TESTNET_BSC_PRIVATE_KEY || process.env.TESTNET_EVM_PRIVATE_KEY);
  if (envKey && /^(0x)?[0-9a-fA-F]{64}$/.test(envKey.trim())) {
    const privateKey = envKey.trim().startsWith('0x') ? envKey.trim() : '0x' + envKey.trim();
    return { privateKey, address: evmAddressFromPrivateKey(privateKey), source: 'env' };
  }
  if (isHostedRuntime()) return null;
  const walletFile = localWalletsFile();
  if (fs.existsSync(walletFile)) {
    const data = JSON.parse(fs.readFileSync(walletFile, 'utf8'));
    if (data?.evm?.privateKey) {
      return { privateKey: data.evm.privateKey, address: data.evm.address || evmAddressFromPrivateKey(data.evm.privateKey), source: 'local' };
    }
  }
  return null;
}

export async function sendTransaction(chainId, signer, { to = null, value = 0n, data = '0x', gasLimit = null, gasPrice = null } = {}) {
  const [nonceHex, priceHex, latestBlock] = await Promise.all([
    rpc(chainId, 'eth_getTransactionCount', [signer.address, 'pending']),
    gasPrice ? Promise.resolve(null) : rpc(chainId, 'eth_gasPrice', []),
    gasPrice ? Promise.resolve(null) : rpc(chainId, 'eth_getBlockByNumber', ['latest', false]),
  ]);
  const nonce = Number(BigInt(nonceHex));
  let price = gasPrice ? BigInt(gasPrice) : BigInt(priceHex);
  if (!gasPrice) {
    // EIP-1559 chains (Sepolia) can raise the base fee while a legacy tx is pending; a tx priced
    // at the current base fee can sit unmined for minutes. Add headroom over both the suggested
    // gas price and the latest base fee. BSC passes an explicit fixed gasPrice and is untouched.
    const baseFee = latestBlock?.baseFeePerGas ? BigInt(latestBlock.baseFeePerGas) : 0n;
    price = price * 2n;
    if (baseFee > 0n && baseFee * 2n > price) price = baseFee * 2n;
  }
  let limit = gasLimit ? BigInt(gasLimit) : null;
  if (!limit) {
    const estimate = await rpc(chainId, 'eth_estimateGas', [{
      from: signer.address, to: to || undefined, value: '0x' + BigInt(value).toString(16), data,
    }]);
    limit = (BigInt(estimate) * 12n) / 10n + 10000n;
  }
  // Public testnet RPCs can lag eth_getTransactionCount; if a node says the nonce is too low,
  // re-sign with the next nonce it suggests and retry (each rejected attempt costs nothing).
  let currentNonce = nonce;
  for (let attempt = 0; attempt < 4; attempt++) {
    const tx = signLegacyTx({
      nonce: currentNonce, gasPrice: price, gasLimit: limit, to, value, data, chainId: EVM_CHAINS[chainId].chainId, privateKey: signer.privateKey,
    });
    try {
      const sentHash = await rpc(chainId, 'eth_sendRawTransaction', [tx.raw]);
      return { hash: sentHash || tx.hash, nonce: currentNonce, gasPrice: price, gasLimit: limit };
    } catch (err) {
      const msg = String(err?.message || err);
      if (/already known/i.test(msg)) return { hash: tx.hash, nonce: currentNonce, gasPrice: price, gasLimit: limit };
      const next = msg.match(/next nonce\D+(\d+)/i);
      if (/nonce too low/i.test(msg) || next) {
        currentNonce = next ? Number(next[1]) : currentNonce + 1;
        continue;
      }
      throw err;
    }
  }
  throw new Error('eth_sendRawTransaction failed: nonce retries exhausted');
}

export async function callContract(chainId, to, data) {
  return rpc(chainId, 'eth_call', [{ to, data }, 'latest']);
}

export async function ethCallUint(chainId, to, data, index = 0) {
  const out = await callContract(chainId, to, data);
  return decodeUint(out, index);
}

export function formatUnits(value, decimals = 18) {
  const n = BigInt(value);
  const base = 10n ** BigInt(decimals);
  const whole = n / base;
  const frac = (n % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

export function parseUnits(text, decimals = 18) {
  const s = String(text).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`Invalid decimal amount: ${text}`);
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) throw new Error(`Too many decimals for amount: ${text}`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
}
