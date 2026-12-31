// Permanent storage layer for SKC Defence Academy.
//
// Why this exists: Render free / Vercel functions have an ephemeral
// filesystem, so writing data/db.json locally loses admin saves on every
// restart/redeploy. This adapter keeps the exact same db object shape the
// routes already use, but persists it in Turso (libSQL) when
// TURSO_DATABASE_URL + TURSO_AUTH_TOKEN are set. Without those env vars it
// falls back to local files (local dev + Render backup behaviour).
//
// Data-loss safety rules implemented here:
//  1. Seed-once: the seed db.json is imported ONLY when the permanent DB
//     has never been seeded and holds no data. Deploys/restarts never
//     overwrite existing permanent data.
//  2. Confirm-before-success: writeDb() resolves only after the permanent
//     DB confirms the write; on failure it throws, so the API returns an
//     error instead of a false "saved".
//  3. No silent clobber: every collection row carries a version. A write
//     only updates collections that actually changed, and only if the
//     version still matches what was read (optimistic concurrency inside
//     one transaction). If another request saved first, the write fails
//     loudly instead of erasing that save.
//  4. Collection-wise rows + version-checked cache: unchanged collections
//     are not re-downloaded/re-uploaded on every request.

import fs from 'fs';
import path from 'path';

const TABLE = 'skc_store';
const DB_PREFIX = 'db:';
const META_KEY = 'meta:seeded';
const TRAFFIC_KEY = 'traffic';
const ATTEMPTS_KEY = 'attempts';

export class StoreConflictError extends Error {
  constructor(message) {
    super(message || 'Data was changed by another request. Please retry.');
    this.name = 'StoreConflictError';
    this.statusCode = 409;
  }
}

function defaultTraffic() {
  return { totalVisits: 0, dailyVisits: {}, sectionVisits: {}, deviceStats: { Mobile: 0, Desktop: 0 }, recentVisits: [] };
}

// Import/restore must NEVER delete live records: an old backup copy
// imported over newer data used to replace whole collections, silently
// dropping records added after that backup (freeTests 4 -> 1 on
// 31 Dec 2026). Merge instead: incoming records update/add, existing
// records missing from the import are always kept.
export function mergeNeverShrink(existing, incoming) {
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const idOf = (x) => (x && typeof x === 'object' && x.id != null ? String(x.id) : null);
    if (existing.every((x) => idOf(x) !== null) && incoming.every((x) => idOf(x) !== null)) {
      const incomingById = new Map(incoming.map((x) => [idOf(x), x]));
      const merged = existing.map((x) => {
        const inc = incomingById.get(idOf(x));
        return inc ? mergeNeverShrink(x, inc) : x;
      });
      const existingIds = new Set(existing.map(idOf));
      for (const inc of incoming) {
        if (!existingIds.has(idOf(inc))) merged.push(inc);
      }
      return merged;
    }
    // Plain arrays (features, tags...): keep the longer one.
    return incoming.length >= existing.length ? incoming : existing;
  }
  if (existing && incoming && typeof existing === 'object' && typeof incoming === 'object') {
    const out = { ...existing };
    for (const [k, v] of Object.entries(incoming)) {
      out[k] = k in existing ? mergeNeverShrink(existing[k], v) : v;
    }
    return out;
  }
  return incoming;
}

// A normal admin delete removes ONE record. A save that makes a protected
// collection lose 2+ records at once is a stale-copy overwrite, not a
// delete — block it loudly instead of losing student data.
const PROTECTED_COLLECTIONS = ['users', 'orders', 'courses', 'freeTests', 'paidTestSeries', 'ebooks', 'pyqs', 'syllabus', 'phase2', 'srtScenarios'];
function nestedCount(collection, value) {
  if (!Array.isArray(value)) return 0;
  if (collection === 'paidTestSeries') return value.reduce((n, s) => n + ((s && s.tests) || []).length, 0);
  if (collection === 'phase2') return value.reduce((n, b) => n + ((b && b.srtMockTests) || []).length, 0);
  return 0;
}
export function assertNoBulkShrink(collection, beforeRaw, value) {
  if (!PROTECTED_COLLECTIONS.includes(collection) || !beforeRaw || !Array.isArray(value)) return;
  let before;
  try { before = JSON.parse(beforeRaw); } catch (e) { return; }
  if (!Array.isArray(before)) return;
  if (before.length - value.length > 1 || nestedCount(collection, before) - nestedCount(collection, value) > 1) {
    throw new StoreConflictError('Save roka gaya: isse purana data delete ho raha tha. Page refresh karke dobara try karo.');
  }
}

function readJsonFileSafe(file, fallback) {
  try {
    if (!file || !fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Turso / libSQL backend
// ---------------------------------------------------------------------------
class TursoBackend {
  constructor(client, seed) {
    this.client = client;
    this.seed = seed; // { db, traffic, attempts }
    this.cache = new Map(); // key -> { version, raw }
    this.initPromise = null;
    this.snapshots = new WeakMap(); // db object -> Map(collection -> {version, raw})
    this.docSnapshots = new WeakMap(); // traffic/attempts object -> {key, version, raw}
  }

  async init() {
    if (!this.initPromise) {
      this.initPromise = this._init().catch((err) => {
        this.initPromise = null; // allow retry on next request
        throw err;
      });
    }
    return this.initPromise;
  }

  async _init() {
    await this.client.execute(
      `CREATE TABLE IF NOT EXISTS ${TABLE} (
         key TEXT PRIMARY KEY,
         value TEXT NOT NULL,
         version INTEGER NOT NULL DEFAULT 1,
         updated_at TEXT NOT NULL
       )`
    );
    const existing = await this.client.execute({
      sql: `SELECT key FROM ${TABLE} WHERE key = ? OR key LIKE ? LIMIT 1`,
      args: [META_KEY, DB_PREFIX + '%'],
    });
    if (existing.rows.length > 0) {
      // Already seeded / has data: never overwrite. Just make sure the
      // meta marker exists so future cold starts skip seeding too.
      await this.client.execute({
        sql: `INSERT OR IGNORE INTO ${TABLE} (key, value, version, updated_at) VALUES (?, ?, 1, ?)`,
        args: [META_KEY, JSON.stringify({ seededAt: new Date().toISOString(), note: 'existing-data' }), new Date().toISOString()],
      });
      return;
    }
    // First ever run on an empty permanent DB: import the seed exactly once,
    // in a single transaction so a crash mid-seed cannot half-import.
    const now = new Date().toISOString();
    const statements = [];
    const seedDb = this.seed.db || {};
    for (const [collection, value] of Object.entries(seedDb)) {
      statements.push({
        sql: `INSERT OR IGNORE INTO ${TABLE} (key, value, version, updated_at) VALUES (?, ?, 1, ?)`,
        args: [DB_PREFIX + collection, JSON.stringify(value), now],
      });
    }
    statements.push({
      sql: `INSERT OR IGNORE INTO ${TABLE} (key, value, version, updated_at) VALUES (?, ?, 1, ?)`,
      args: [TRAFFIC_KEY, JSON.stringify(this.seed.traffic || defaultTraffic()), now],
    });
    statements.push({
      sql: `INSERT OR IGNORE INTO ${TABLE} (key, value, version, updated_at) VALUES (?, ?, 1, ?)`,
      args: [ATTEMPTS_KEY, JSON.stringify(this.seed.attempts || []), now],
    });
    statements.push({
      sql: `INSERT OR IGNORE INTO ${TABLE} (key, value, version, updated_at) VALUES (?, ?, 1, ?)`,
      args: [META_KEY, JSON.stringify({ seededAt: now, source: 'data/db.json' }), now],
    });
    await this.client.batch(statements, 'write');
  }

  // Fetch raw values for keys, using the version-checked cache so unchanged
  // (potentially large) collections are not downloaded again.
  async _fetch(keys) {
    await this.init();
    const versionRows = await this.client.execute({
      sql: `SELECT key, version FROM ${TABLE} WHERE key IN (${keys.map(() => '?').join(',')})`,
      args: keys,
    });
    const versions = new Map(versionRows.rows.map((r) => [r.key, Number(r.version)]));
    const stale = keys.filter((k) => {
      if (!versions.has(k)) return false;
      const cached = this.cache.get(k);
      return !cached || cached.version !== versions.get(k);
    });
    if (stale.length > 0) {
      const rows = await this.client.execute({
        sql: `SELECT key, value, version FROM ${TABLE} WHERE key IN (${stale.map(() => '?').join(',')})`,
        args: stale,
      });
      for (const row of rows.rows) {
        this.cache.set(row.key, { version: Number(row.version), raw: row.value });
      }
    }
    const out = new Map();
    for (const k of keys) {
      if (!versions.has(k)) {
        this.cache.delete(k);
        out.set(k, null);
      } else {
        out.set(k, this.cache.get(k));
      }
    }
    return out;
  }

  async _fetchAllDbKeys() {
    await this.init();
    const rows = await this.client.execute({
      sql: `SELECT key FROM ${TABLE} WHERE key LIKE ?`,
      args: [DB_PREFIX + '%'],
    });
    return rows.rows.map((r) => r.key);
  }

  async readDb() {
    const keys = await this._fetchAllDbKeys();
    const entries = await this._fetch(keys);
    const db = {};
    const snapshot = new Map();
    for (const key of keys) {
      const entry = entries.get(key);
      if (!entry) continue;
      const collection = key.slice(DB_PREFIX.length);
      db[collection] = JSON.parse(entry.raw);
      snapshot.set(collection, { version: entry.version, raw: entry.raw });
    }
    this.snapshots.set(db, snapshot);
    return db;
  }

  // Write changed collections in ONE transaction with version checks.
  // Throws StoreConflictError if another writer saved first; throws the
  // underlying error if the DB write itself fails. Never resolves early.
  async _writeEntries(changes) {
    // changes: [{ key, raw, expectedVersion }] expectedVersion 0 = must not exist
    if (changes.length === 0) return;
    const now = new Date().toISOString();
    const tx = await this.client.transaction('write');
    try {
      for (const change of changes) {
        let result;
        if (change.expectedVersion === 0) {
          result = await tx.execute({
            sql: `INSERT OR IGNORE INTO ${TABLE} (key, value, version, updated_at) VALUES (?, ?, 1, ?)`,
            args: [change.key, change.raw, now],
          });
          if (Number(result.rowsAffected) === 0) {
            // Row appeared since our read: only OK if identical content.
            const current = await tx.execute({
              sql: `SELECT value FROM ${TABLE} WHERE key = ?`,
              args: [change.key],
            });
            if (!current.rows.length || current.rows[0].value !== change.raw) {
              throw new StoreConflictError();
            }
          }
        } else {
          result = await tx.execute({
            sql: `UPDATE ${TABLE} SET value = ?, version = version + 1, updated_at = ? WHERE key = ? AND version = ?`,
            args: [change.raw, now, change.key, change.expectedVersion],
          });
          if (Number(result.rowsAffected) === 0) {
            throw new StoreConflictError();
          }
        }
      }
      await tx.commit();
    } catch (err) {
      try { await tx.rollback(); } catch (e) { /* already closed */ }
      throw err;
    }
    // Refresh cache for written keys (version bumped by exactly 1, or 1 for new).
    for (const change of changes) {
      const newVersion = change.expectedVersion === 0 ? 1 : change.expectedVersion + 1;
      this.cache.set(change.key, { version: newVersion, raw: change.raw });
    }
  }

  async writeDb(db) {
    await this.init();
    const snapshot = this.snapshots.get(db) || new Map();
    const changes = [];
    const nextSnapshot = new Map();
    for (const [collection, value] of Object.entries(db)) {
      if (value === undefined) continue;
      const before = snapshot.get(collection);
      assertNoBulkShrink(collection, before && before.raw, value);
      const raw = JSON.stringify(value);
      if (before && before.raw === raw) {
        nextSnapshot.set(collection, before);
        continue;
      }
      changes.push({
        key: DB_PREFIX + collection,
        raw,
        expectedVersion: before ? before.version : 0,
      });
      nextSnapshot.set(collection, {
        version: before ? before.version + 1 : 1,
        raw,
      });
    }
    // Collections deleted from the object are intentionally NOT deleted in
    // the DB (routes never delete top-level collections; import-db replaces
    // content). This makes accidental data loss impossible via writeDb.
    await this._writeEntries(changes);
    this.snapshots.set(db, nextSnapshot);
    return true;
  }

  // Admin restore/import: MERGE into current data (transactional +
  // version-checked). Records missing from the import are kept, never
  // deleted, so importing an old backup cannot erase newer data.
  async replaceDb(db) {
    await this.init();
    const keys = await this._fetchAllDbKeys();
    const entries = await this._fetch(keys);
    const changes = [];
    for (const [collection, value] of Object.entries(db)) {
      if (value === undefined) continue;
      const entry = entries.get(DB_PREFIX + collection);
      const current = entry ? JSON.parse(entry.raw) : undefined;
      const merged = current === undefined ? value : mergeNeverShrink(current, value);
      const raw = JSON.stringify(merged);
      if (entry && entry.raw === raw) continue;
      changes.push({
        key: DB_PREFIX + collection,
        raw,
        expectedVersion: entry ? entry.version : 0,
      });
    }
    await this._writeEntries(changes);
    return true;
  }

  async _readDoc(key, fallback) {
    const entries = await this._fetch([key]);
    const entry = entries.get(key);
    if (!entry) {
      const doc = structuredClone(fallback);
      this.docSnapshots.set(doc, { key, version: 0, raw: null });
      return doc;
    }
    const doc = JSON.parse(entry.raw);
    this.docSnapshots.set(doc, { key, version: entry.version, raw: entry.raw });
    return doc;
  }

  async _writeDoc(key, doc) {
    await this.init();
    const raw = JSON.stringify(doc);
    const before = this.docSnapshots.get(doc);
    if (before && before.raw === raw) return true;
    await this._writeEntries([
      { key, raw, expectedVersion: before ? before.version : 0 },
    ]);
    this.docSnapshots.set(doc, {
      key,
      version: before && before.version ? before.version + 1 : 1,
      raw,
    });
    return true;
  }

  readTraffic() { return this._readDoc(TRAFFIC_KEY, defaultTraffic()); }
  writeTraffic(data) { return this._writeDoc(TRAFFIC_KEY, data); }
  readAttempts() { return this._readDoc(ATTEMPTS_KEY, []); }
  writeAttempts(data) { return this._writeDoc(ATTEMPTS_KEY, data); }
}

// ---------------------------------------------------------------------------
// Local file backend (no env vars): same async interface, atomic writes.
// ---------------------------------------------------------------------------
class FileBackend {
  constructor(files) {
    this.files = files; // { db, traffic, attempts }
    this.queue = Promise.resolve();
  }

  async init() { return true; }

  _atomicWrite(file, data) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file); // atomic on same filesystem: no half-written db
  }

  _enqueue(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async readDb() {
    return readJsonFileSafe(this.files.db, {});
  }

  async writeDb(db) {
    return this._enqueue(() => {
      this._atomicWrite(this.files.db, db);
      return true;
    });
  }

  async replaceDb(db) {
    const current = await this.readDb();
    const merged = { ...current };
    for (const [collection, value] of Object.entries(db)) {
      if (value === undefined) continue;
      merged[collection] = collection in current ? mergeNeverShrink(current[collection], value) : value;
    }
    return this._enqueue(() => {
      this._atomicWrite(this.files.db, merged);
      return true;
    });
  }

  async readTraffic() {
    return readJsonFileSafe(this.files.traffic, defaultTraffic());
  }

  async writeTraffic(data) {
    return this._enqueue(() => {
      this._atomicWrite(this.files.traffic, data);
      return true;
    });
  }

  async readAttempts() {
    return readJsonFileSafe(this.files.attempts, []);
  }

  async writeAttempts(data) {
    return this._enqueue(() => {
      this._atomicWrite(this.files.attempts, data);
      return true;
    });
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------
export function createStore(options = {}) {
  const {
    dataDir,
    seedDbFile,
    env = process.env,
    client = null, // injectable for tests
  } = options;

  const files = {
    db: path.join(dataDir, 'db.json'),
    traffic: path.join(dataDir, 'traffic.json'),
    attempts: path.join(dataDir, 'test_attempts.json'),
  };

  const tursoUrl = env.TURSO_DATABASE_URL;
  const tursoToken = env.TURSO_AUTH_TOKEN;

  if (client || (tursoUrl && tursoToken)) {
    let libsqlClient = client;
    if (!libsqlClient) {
      // Lazy require-style import avoided: @libsql/client is ESM-friendly,
      // but keep creation synchronous via dynamic import wrapper below.
      throw new Error('createStore: pass a libsql client or use createStoreFromEnv()');
    }
    const seed = {
      db: readJsonFileSafe(seedDbFile || files.db, {}),
      traffic: readJsonFileSafe(files.traffic, defaultTraffic()),
      attempts: readJsonFileSafe(files.attempts, []),
    };
    const backend = new TursoBackend(libsqlClient, seed);
    backend.mode = 'turso';
    return backend;
  }

  const backend = new FileBackend(files);
  backend.mode = 'file';
  return backend;
}

export async function createStoreFromEnv(options = {}) {
  const { env = process.env } = options;
  if (env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN) {
    const { createClient } = await import('@libsql/client');
    const client = createClient({
      url: env.TURSO_DATABASE_URL,
      authToken: env.TURSO_AUTH_TOKEN,
    });
    return createStore({ ...options, client });
  }
  if (env.TURSO_DATABASE_URL || env.TURSO_AUTH_TOKEN) {
    // Half-configured permanent DB must fail loudly, never silently fall
    // back to ephemeral files where saves would be lost.
    throw new Error('TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must both be set');
  }
  return createStore(options);
}

export { TursoBackend, FileBackend, defaultTraffic };
