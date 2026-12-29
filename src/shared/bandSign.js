/**
 * Client-side signing for price-band changes (simulated client-held HMAC key).
 * Shared by the browser dashboard (WebCrypto) and Node tests (globalThis.crypto.subtle).
 *
 * Canonical message: band-change:v1:<tenant>:<nonce>:<JSON of guarded keys present, sorted>
 */

export const BAND_GUARDED_KEYS = Object.freeze(['bandAction', 'priceBandPct']);

export function bandPayload(patch) {
  const out = {};
  for (const key of BAND_GUARDED_KEYS) {
    if (patch && Object.prototype.hasOwnProperty.call(patch, key)) out[key] = patch[key];
  }
  return out;
}

export function bandMessage(patch, nonce, tenant) {
  return `band-change:v1:${tenant}:${nonce}:${JSON.stringify(bandPayload(patch))}`;
}

function bytesToHex(bytes) {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function randomNonce() {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/** Returns true when the patch touches at least one guarded price-band key. */
export function touchesBandKeys(patch) {
  return Object.keys(bandPayload(patch)).length > 0;
}

/**
 * Sign the guarded keys present in `patch` using `bandAuth` from /api/meta.
 * Returns { nonce, mac } or null when the patch has no guarded keys.
 */
export async function signBandPatch(patch, bandAuth) {
  if (!touchesBandKeys(patch)) return null;
  if (!bandAuth || !bandAuth.signingKey || !bandAuth.tenant) throw new Error('Band signing key unavailable');
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error('WebCrypto is unavailable in this browser');
  const nonce = randomNonce();
  // The simulated signing key is used as a UTF-8 string on both sides (WebCrypto + Node HMAC).
  const key = await subtle.importKey(
    'raw', new TextEncoder().encode(String(bandAuth.signingKey)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const message = bandMessage(patch, nonce, bandAuth.tenant);
  const sig = await subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return { nonce, mac: bytesToHex(new Uint8Array(sig)) };
}
