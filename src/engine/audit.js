const MAX_AUDIT_ENTRIES = 5000;

function cloneSafe(value) {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

/**
 * Append-only in-memory audit log (local lab equivalent of the append-only audit store).
 * Every entry records who / what / before / after plus simulation and wall-clock time.
 * Secrets must never be passed here; key events only carry prefixes and ids.
 */
export class AuditLog {
  constructor() {
    this.entries = [];
    this.seq = 0;
  }

  add({ t = 0, actor = 'operator', action, target = '', before = null, after = null, detail = '', simTime = 0 } = {}) {
    const entry = {
      id: ++this.seq,
      wall: new Date().toISOString(),
      t: Number.isFinite(Number(t)) ? Number(t) : 0,
      simTimeMs: Number.isFinite(Number(simTime)) ? Number(simTime) : 0,
      actor: String(actor || 'operator').slice(0, 80),
      action: String(action || 'event').slice(0, 80),
      target: String(target || '').slice(0, 160),
      before: cloneSafe(before),
      after: cloneSafe(after),
      detail: typeof detail === 'string' ? detail.slice(0, 600) : cloneSafe(detail),
    };
    this.entries.push(entry);
    // Trim in batches: removing one entry per add would shift the whole array on every write.
    if (this.entries.length > MAX_AUDIT_ENTRIES + 250) {
      this.entries.splice(0, this.entries.length - MAX_AUDIT_ENTRIES);
    }
    return entry;
  }

  /** Newest first. `type` matches an action prefix (e.g. "config", "order", "key"). */
  list({ limit = 100, since = 0, type = null, actor = null } = {}) {
    const max = Math.max(1, Math.min(1000, Number(limit) || 100));
    const minId = Number(since) || 0;
    const out = [];
    for (let i = this.entries.length - 1; i >= 0 && out.length < max; i--) {
      const e = this.entries[i];
      if (e.id <= minId) break;
      if (type && !e.action.startsWith(type)) continue;
      if (actor && e.actor !== actor) continue;
      out.push(e);
    }
    return out;
  }

  get size() {
    return this.entries.length;
  }
}
