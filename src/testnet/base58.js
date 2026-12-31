// Minimal base58 (Bitcoin alphabet) used for Solana public keys and signatures.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) MAP[ALPHABET.charCodeAt(i)] = i;

export function base58Encode(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (input.length === 0) return '';
  let zeros = 0;
  while (zeros < input.length && input[zeros] === 0) zeros++;
  let num = 0n;
  for (const b of input) num = (num << 8n) | BigInt(b);
  let out = '';
  while (num > 0n) {
    out = ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  return '1'.repeat(zeros) + out;
}

export function base58Decode(text) {
  if (typeof text !== 'string') throw new Error('base58 input must be a string');
  let zeros = 0;
  while (zeros < text.length && text[zeros] === '1') zeros++;
  let num = 0n;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    const val = code < 128 ? MAP[code] : -1;
    if (val < 0) throw new Error(`invalid base58 character: ${ch}`);
    num = num * 58n + BigInt(val);
  }
  const bytes = [];
  while (num > 0n) {
    bytes.unshift(Number(num & 0xffn));
    num >>= 8n;
  }
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes]);
}
