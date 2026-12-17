// SQLite via Node's built-in node:sqlite (no native deps). Each module ships its own migrations.
import { DatabaseSync } from 'node:sqlite';

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, at INTEGER NOT NULL)');
  return db;
}

// migrations: [{ id: 'auth-001', sql: '...' }]; ids must be globally unique and never edited once shipped.
export function migrate(db, migrations) {
  const done = new Set(db.prepare('SELECT id FROM _migrations').all().map((r) => r.id));
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    tx(db, () => {
      db.exec(m.sql);
      db.prepare('INSERT INTO _migrations (id, at) VALUES (?, ?)').run(m.id, Date.now());
    });
  }
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
