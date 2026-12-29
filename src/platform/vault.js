import crypto from 'node:crypto';

/** Documentation-only static egress IPs (TEST-NET-3) used by the simulated hosts. */
export const EGRESS_IPS = Object.freeze([
  { ip: '203.0.113.10', role: 'Trading host (primary)' },
  { ip: '203.0.113.20', role: 'Watchdog / API host' },
]);

const DANGEROUS_PERMISSIONS = new Set([
  'withdraw', 'withdrawal', 'withdrawals', 'transfer', 'transfers', 'internal-transfer', 'universal-transfer',
]);
const ALLOWED_PERMISSIONS = new Set(['read', 'trade']);
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const MAX_KEYS = 20;

const bad = (message) => {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
};

const nowIso = () => new Date().toISOString();

/**
 * Local envelope-encryption vault (simulated KMS).
 * - Each API secret is encrypted with its own AES-256-GCM data key.
 * - Data keys are wrapped by an in-memory master key (the local "KMS").
 * - The public view only ever exposes the key prefix and metadata; there is no read-back API.
 * Plaintext is never written to the audit log, alerts, snapshots or disk.
 */
export class SecretVault {
  constructor() {
    this.masterKeyId = 'local-kms-sim/master-v1';
    this.masterKey = crypto.randomBytes(32);
    this.seq = 0;
    this.records = new Map();
  }

  _encrypt(key, plaintext) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const input = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
    return {
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
  }

  _decrypt(key, box) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(box.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  }

  _wrapDataKey(dataKey) {
    // Store the random data key as base64 text so it survives the utf-8 text envelope intact.
    return this._encrypt(this.masterKey, dataKey.toString('base64'));
  }

  _unwrapDataKey(record) {
    return Buffer.from(this._decrypt(this.masterKey, record.wrappedDataKey), 'base64');
  }

  /** Internal self-check only: proves the encrypted secret round-trips without exposing it. */
  _canDecrypt(record) {
    try {
      const dataKey = this._unwrapDataKey(record);
      const plain = this._decrypt(dataKey, record.secretEnc);
      dataKey.fill(0);
      return typeof plain === 'string' && plain.length > 0;
    } catch {
      return false;
    }
  }

  list() {
    return [...this.records.values()].map((r) => this.view(r));
  }

  get(id) {
    return this.records.get(Number(id)) || null;
  }

  view(record) {
    if (!record) return null;
    return {
      id: record.id,
      label: record.label,
      venue: record.venue,
      prefix: record.prefix,
      permissions: [...record.permissions],
      whitelistedIps: [...record.whitelistedIps],
      status: record.status,
      statusReason: record.statusReason,
      version: record.version,
      createdAt: record.createdAt,
      lastCheckAt: record.lastCheckAt,
      lastCheckResult: record.lastCheckResult,
      lastTestIp: record.lastTestIp,
      rotatedAt: record.rotatedAt,
      revokedAt: record.revokedAt,
      encryption: {
        alg: 'AES-256-GCM envelope',
        kmsKeyId: this.masterKeyId,
        wrappedDataKey: true,
        readable: false,
      },
    };
  }

  add({ label, apiKey, secret, permissions, whitelistedIps, venue } = {}, { simTime = 0 } = {}) {
    if (this.records.size >= MAX_KEYS) throw bad(`Key vault is full (${MAX_KEYS} keys max in the lab)`);
    const cleanLabel = String(label ?? '').trim().slice(0, 48) || 'Simulated venue key';
    if (typeof apiKey !== 'string' || apiKey.trim().length < 8) {
      throw bad('API key must be at least 8 characters');
    }
    if (typeof secret !== 'string' || secret.trim().length < 8) {
      throw bad('API secret must be at least 8 characters');
    }
    const perms = Array.isArray(permissions)
      ? permissions.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
      : [];
    const dangerous = perms.filter((p) => DANGEROUS_PERMISSIONS.has(p));
    if (dangerous.length > 0) {
      throw bad(`Key rejected: permission check found ${dangerous.join(', ')} rights. Only trade + read keys are accepted — withdrawal and transfer rights are forbidden.`);
    }
    const unknown = perms.filter((p) => !ALLOWED_PERMISSIONS.has(p));
    if (unknown.length > 0) throw bad(`Key rejected: unsupported permission "${unknown[0]}"`);
    if (!perms.includes('trade')) throw bad('Key rejected: the trade permission is required for bot keys');
    const cleanPerms = [...new Set(perms)].sort();
    const ips = Array.isArray(whitelistedIps)
      ? [...new Set(whitelistedIps.map((ip) => String(ip).trim()).filter((ip) => IPV4.test(ip)))]
      : [];
    if (ips.length === 0) throw bad('Add at least one whitelisted IP');

    const rawKey = apiKey.trim();
    const rawSecret = secret.trim();
    const dataKey = crypto.randomBytes(32);
    const wrappedDataKey = this._wrapDataKey(dataKey);
    const secretEnc = this._encrypt(dataKey, rawSecret);
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const prefix = `${rawKey.slice(0, 6)}…`;
    const requiredIps = EGRESS_IPS.map((e) => e.ip);
    const allRequired = requiredIps.every((ip) => ips.includes(ip));
    const now = nowIso();
    const record = {
      id: ++this.seq,
      label: cleanLabel,
      venue: String(venue ?? 'Simulated venue').slice(0, 40),
      prefix,
      keyHash,
      permissions: cleanPerms,
      whitelistedIps: ips,
      status: allRequired ? 'pending_test' : 'pending_ip',
      statusReason: allRequired
        ? 'IPs whitelisted — run a signed test request to activate'
        : `Add both egress IPs (${requiredIps.join(', ')}) before testing`,
      version: 1,
      createdAt: now,
      createdAtSim: simTime,
      lastCheckAt: null,
      lastCheckResult: null,
      lastTestIp: null,
      rotatedAt: null,
      revokedAt: null,
      wrappedDataKey,
      secretEnc,
    };
    dataKey.fill(0);
    if (!this._canDecrypt(record)) throw bad('Vault self-check failed while sealing the secret');
    this.records.set(record.id, record);
    return this.view(record);
  }

  /**
   * Simulated exchange permission endpoint + signed test request from an egress IP.
   * The key is only activated when both static IPs are whitelisted and the request IP is one of them.
   */
  test(id, { requestIp, signedRequest = true } = {}) {
    const record = this.get(id);
    if (!record) throw bad(`Unknown API key: ${id}`);
    if (record.status === 'revoked') throw bad('Key is revoked and cannot be tested');
    const requiredIps = EGRESS_IPS.map((e) => e.ip);
    const missing = requiredIps.filter((ip) => !record.whitelistedIps.includes(ip));
    const ip = String(requestIp ?? '').trim() || requiredIps[0];
    const fail = (message, status) => {
      record.status = status;
      record.statusReason = message;
      record.lastCheckAt = nowIso();
      record.lastCheckResult = `Failed: ${message}`;
      const err = bad(message);
      err.keyView = this.view(record);
      return err;
    };
    if (!signedRequest) throw fail('Signed test request was not produced', missing.length ? 'pending_ip' : 'pending_test');
    if (missing.length > 0) throw fail(`Whitelist check failed: missing egress IPs ${missing.join(', ')}`, 'pending_ip');
    if (!record.whitelistedIps.includes(ip)) throw fail(`Signed test request came from ${ip}, which is not whitelisted for this key`, 'pending_test');
    if (!record.permissions.includes('trade')) throw fail('Permission check failed: trade permission missing', 'pending_test');
    // Verify the sealed secret is intact (simulates signing the request with the decrypted data key).
    const ok = this._canDecrypt(record);
    record.status = 'active';
    record.statusReason = 'Permission check passed (trade-only), signed test request OK';
    record.lastCheckAt = nowIso();
    record.lastCheckResult = ok ? `Signed test OK from ${ip}` : 'Vault decrypt self-check failed';
    record.lastTestIp = ip;
    if (!ok) throw fail('Sealed secret failed integrity check', 'pending_test');
    return this.view(record);
  }

  rotate(id, { newSecret } = {}) {
    const record = this.get(id);
    if (!record) throw bad(`Unknown API key: ${id}`);
    if (record.status === 'revoked') throw bad('Key is revoked and cannot be rotated');
    const secret = typeof newSecret === 'string' && newSecret.trim().length >= 8
      ? newSecret.trim()
      : crypto.randomBytes(24).toString('hex'); // simulated newly issued secret, never displayed
    const dataKey = crypto.randomBytes(32);
    const wrappedDataKey = this._wrapDataKey(dataKey);
    const secretEnc = this._encrypt(dataKey, secret);
    dataKey.fill(0);
    record.wrappedDataKey = wrappedDataKey;
    record.secretEnc = secretEnc;
    record.version += 1;
    record.rotatedAt = nowIso();
    record.status = 'pending_test';
    record.statusReason = 'Secret rotated — signed test request required';
    record.lastCheckAt = null;
    record.lastCheckResult = null;
    if (!this._canDecrypt(record)) throw bad('Vault self-check failed after rotation');
    return this.view(record);
  }

  revoke(id) {
    const record = this.get(id);
    if (!record) throw bad(`Unknown API key: ${id}`);
    if (record.status === 'revoked') return this.view(record);
    record.status = 'revoked';
    record.statusReason = 'Revoked by operator — key cannot be used or tested';
    record.revokedAt = nowIso();
    // Overwrite wrapped key material; the sealed secret can no longer be opened.
    record.wrappedDataKey = { alg: 'aes-256-gcm', iv: '', tag: '', ciphertext: '' };
    return this.view(record);
  }
}
