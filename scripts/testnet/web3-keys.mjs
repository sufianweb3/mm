// Zero-dependency testnet key helpers (EVM secp256k1 + Solana ed25519).
import crypto from 'node:crypto';
import { base58Encode, base58Decode } from '../../src/testnet/base58.js';

export function keccak256Hex(input) {
  const data = typeof input === 'string' ? Buffer.from(input.replace(/^0x/, ''), 'hex') : Buffer.from(input);
  return '0x' + crypto.createHash('keccak-256').update(data).digest('hex');
}

export function toChecksumAddress(address) {
  const lower = address.toLowerCase().replace(/^0x/, '');
  const hash = crypto.createHash('keccak-256').update(lower).digest('hex');
  let out = '0x';
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out;
}

export function evmPublicKey(privHex) {
  const priv = Buffer.from(privHex.replace(/^0x/, ''), 'hex');
  if (priv.length !== 32) throw new Error('EVM private key must be 32 bytes');
  const ecdh = crypto.createECDH('secp256k1');
  ecdh.setPrivateKey(priv);
  return ecdh.getPublicKey(null, 'uncompressed');
}

export function evmAddressFromPrivateKey(privHex) {
  const pub = evmPublicKey(privHex);
  const hash = crypto.createHash('keccak-256').update(pub.subarray(1)).digest('hex');
  return toChecksumAddress(hash.slice(-40));
}

export function generateEvmWallet() {
  let priv;
  do { priv = crypto.randomBytes(32); } while (BigInt('0x' + priv.toString('hex')) === 0n || BigInt('0x' + priv.toString('hex')) >= 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n);
  const privateKey = '0x' + priv.toString('hex');
  return { address: evmAddressFromPrivateKey(privateKey), privateKey };
}

// Solana keypair is stored as the 64-byte secret key (seed || public key), base58 encoded.
export function generateSolanaWallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const pub = Buffer.from(pubJwk.x, 'base64url');
  const seed = Buffer.from(privJwk.d, 'base64url');
  const secretKey = Buffer.concat([seed, pub]);
  return { address: base58Encode(pub), publicKey: base58Encode(pub), secretKey: base58Encode(secretKey), seed: seed.toString('hex') };
}

export function solanaAddressFromSecret(secretB58) {
  const raw = base58Decode(secretB58);
  const pub = raw.length === 64 ? raw.subarray(32) : raw;
  return base58Encode(pub);
}
