// SQLite via Node's built-in node:sqlite (no native deps). Each module ships its own migrations.
import { DatabaseSync } from 'node:sqlite';

const CHECKPOINT_MODES = new Set(['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE']);

export function openDb(path) {
  const db = new DatabaseSync(path);
  // synchronous NORMAL is safe under WAL: a power cut can lose the last commits but never corrupts the file.
  // Measured: autocommit inserts 9.5k/s with FULL (node default) vs 83.7k/s with NORMAL. cache_size -20000 = 20 MB.
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;
    PRAGMA cache_size = -20000; PRAGMA temp_store = MEMORY;`);
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, at INTEGER NOT NULL)');
  return db;
}

// migrations: [{ id: 'auth-001', sql: '...' }]; ids must be globally unique and never edited once shipped.
// fkOff: a table rebuild (SQLite's 12-step recipe). Dropping a parent table with foreign keys on cascades into children,
// and the pragma cannot change inside a transaction, so it is switched off around the migration and checked after it.
export function migrate(db, migrations) {
  const done = new Set(db.prepare('SELECT id FROM _migrations').all().map((r) => r.id));
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    if (m.fkOff) db.exec('PRAGMA foreign_keys = OFF');
    try {
      tx(db, () => {
        db.exec(m.sql);
        if (m.fkOff && db.prepare('PRAGMA foreign_key_check').all().length) throw new Error(`Migration ${m.id} left broken foreign keys`);
        db.prepare('INSERT INTO _migrations (id, at) VALUES (?, ?)').run(m.id, Date.now());
      });
    } finally {
      if (m.fkOff) db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

// Re-entrant: a tx() called inside another tx() runs as a SAVEPOINT, so an inner failure undoes only its own work.
const depth = new WeakMap(); // db -> number of open tx() calls
export function tx(db, fn) {
  const level = depth.get(db) ?? 0;
  const sp = `kiln_sp_${level}`;
  depth.set(db, level + 1);
  db.exec(level ? `SAVEPOINT ${sp}` : 'BEGIN');
  try {
    const r = fn();
    db.exec(level ? `RELEASE ${sp}` : 'COMMIT');
    return r;
  } catch (e) {
    // SQLite may already have rolled the transaction back (e.g. SQLITE_FULL); the original error is the one to report.
    try { db.exec(level ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK'); } catch { /* nothing left to roll back */ }
    throw e;
  } finally {
    depth.set(db, level);
  }
}

// Moves WAL pages into the main file. PASSIVE never blocks readers or writers; TRUNCATE also empties the -wal file.
export function checkpoint(db, mode = 'PASSIVE') {
  if (!CHECKPOINT_MODES.has(mode)) throw new Error(`Unknown checkpoint mode ${mode}`);
  const r = db.prepare(`PRAGMA wal_checkpoint(${mode})`).get();
  return { busy: r.busy, log: r.log, checkpointed: r.checkpointed };
}
